/*
 * 套磁助手 · Gmail 接入
 *
 * 用 Google Identity Services 在浏览器里直接拿一个只读的访问令牌，
 * 然后调用 Gmail API 读取“和某位老师 / 某所学校往来的邮件”的标题、发件人和时间；
 * 只有使用者点「译」时，才读取那一封邮件的正文。
 * 没有后端；令牌只放在内存里，刷新页面即失效。
 */
(function () {
  'use strict';

  const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
  const API = 'https://gmail.googleapis.com/gmail/v1/users/me/';
  const GIS_SRC = 'https://accounts.google.com/gsi/client';
  const MAX_PER_TEACHER = 500;

  class GmailError extends Error {
    constructor(kind, message, status) {
      super(message);
      this.name = 'GmailError';
      this.kind = kind; // config | network | auth | cancelled | api
      this.status = status || 0;
    }
  }

  let gisPromise = null;
  let token = '';
  let tokenExpiry = 0;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** 限制并发地跑一组异步任务。 */
  async function pool(items, size, worker) {
    const out = new Array(items.length);
    let next = 0;
    async function run() {
      while (next < items.length) {
        const i = next++;
        out[i] = await worker(items[i], i);
      }
    }
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, run));
    return out;
  }

  /** Gmail 的 snippet 带 HTML 实体（&#39; 等），转回纯文本。 */
  function decodeEntities(s) {
    if (!s || s.indexOf('&') === -1) return s || '';
    return new DOMParser().parseFromString(s, 'text/html').documentElement.textContent || '';
  }

  /** 解析 `"张三" <zhang@x.edu.cn>` 这样的 From 头。 */
  function parseAddress(raw) {
    const text = String(raw || '').trim();
    const m = text.match(/^(.*?)<([^<>]+)>\s*$/);
    if (m) {
      return { name: m[1].trim().replace(/^"(.*)"$/, '$1').trim(), addr: m[2].trim().toLowerCase() };
    }
    return { name: '', addr: text.toLowerCase() };
  }

  function toRecord(msg, myAddr) {
    if (!msg) return null;
    const labels = msg.labelIds || [];
    if (labels.includes('DRAFT') || labels.includes('TRASH') || labels.includes('CHAT')) return null;
    const hd = {};
    ((msg.payload && msg.payload.headers) || []).forEach((x) => {
      hd[String(x.name).toLowerCase()] = x.value;
    });
    const from = parseAddress(hd.from);
    return {
      id: msg.id,
      threadId: msg.threadId || '',
      source: 'gmail',
      subject: (hd.subject || '').trim(),
      snippet: decodeEntities(msg.snippet || ''),
      date: Number(msg.internalDate) || Date.parse(hd.date) || 0,
      fromAddr: from.addr,
      fromName: from.name,
      sent: labels.includes('SENT') || (!!myAddr && from.addr === myAddr),
      spam: labels.includes('SPAM'),
      starred: false,
    };
  }

  const NOT_JUNK = ' -in:trash -in:drafts -in:chats';

  /** 和这些邮箱有关的全部邮件：对方发来的、发给对方的、抄送对方的。地址也可以只是域名（如 stanford.edu）。 */
  function buildQuery(addresses) {
    const parts = addresses.map((a) => 'from:' + a + ' OR to:' + a + ' OR cc:' + a);
    return '(' + parts.join(' OR ') + ')' + NOT_JUNK;
  }

  /**
   * 海外申请用：很多学校的网申系统用第三方域名发信（按学校邮箱域名查不到），
   * 所以再按“学校英文全名 + 申请相关的词”找一遍确认信和结果通知。
   */
  function buildPhraseQuery(phrase) {
    const name = String(phrase || '').replace(/["(){}]/g, ' ').replace(/\s+/g, ' ').trim();
    if (name.length < 4) return '';
    return (
      '"' + name + '"' +
      ' (application OR applying OR applied OR admission OR admissions OR 申请)' +
      ' (received OR submitted OR submission OR confirmation OR complete OR decision OR status OR interview OR 提交 OR 收到 OR 确认 OR 结果)' +
      NOT_JUNK
    );
  }

  /* ---------- 读取正文（只在翻译时用到） ---------- */

  function base64UrlBytes(data) {
    const bin = atob(String(data).replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function decodeBytes(bytes, charset) {
    try {
      return new TextDecoder(charset || 'utf-8').decode(bytes);
    } catch (_) {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }

  const partHeader = (part, name) => {
    const hit = (part.headers || []).find((x) => String(x.name).toLowerCase() === name);
    return hit ? String(hit.value) : '';
  };

  /** 在邮件结构里找出正文：优先纯文本，其次 HTML；附件不算。 */
  function findBodyParts(payload) {
    const found = { plain: null, html: null };
    (function walk(part) {
      if (!part) return;
      const type = String(part.mimeType || '').toLowerCase();
      const isAttachment = !!part.filename || /attachment/i.test(partHeader(part, 'content-disposition'));
      if (!isAttachment && part.body && (part.body.data || part.body.attachmentId)) {
        if (type === 'text/plain' && !found.plain) found.plain = part;
        else if (type === 'text/html' && !found.html) found.html = part;
      }
      (part.parts || []).forEach(walk);
    })(payload);
    return found;
  }

  /** HTML 正文转成纯文本。用 DOMParser 解析出的文档是惰性的：不执行脚本，也不加载图片。 */
  function htmlToText(html) {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    doc
      .querySelectorAll('script, style, head, title, .gmail_quote, .gmail_quote_container, blockquote[type="cite"], #divRplyFwdMsg, #divRplyFwdMsg ~ *')
      .forEach((n) => n.remove());
    doc.querySelectorAll('br').forEach((n) => n.replaceWith(doc.createTextNode('\n')));
    doc
      .querySelectorAll('p, div, li, tr, h1, h2, h3, h4, h5, h6, table, section, article, ul, ol, pre, hr')
      .forEach((n) => n.after(doc.createTextNode('\n')));
    doc.querySelectorAll('p').forEach((n) => n.after(doc.createTextNode('\n')));
    return (doc.body ? doc.body.textContent || '' : '')
      .replace(/ /g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const Gmail = {
    GmailError,
    pool,

    /** 按需加载 Google 登录脚本；连不上 Google 时给出明确提示而不是一直转圈。 */
    loadGis() {
      if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
      if (gisPromise) return gisPromise;
      gisPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = GIS_SRC;
        script.async = true;
        const fail = () => {
          clearTimeout(timer);
          script.remove();
          gisPromise = null;
          reject(new GmailError('network', '无法连接 Google，请检查网络（国内网络需要能访问 Google）'));
        };
        const timer = setTimeout(fail, 12000);
        script.onload = () => {
          clearTimeout(timer);
          resolve();
        };
        script.onerror = fail;
        document.head.appendChild(script);
      });
      return gisPromise;
    },

    hasToken() {
      return !!token && Date.now() < tokenExpiry - 60000;
    },

    /**
     * 确保有可用的访问令牌。需要时会弹出 Google 授权窗口，
     * 所以必须在用户点击的回调里调用，否则会被浏览器拦截。
     */
    async ensureToken(clientId, loginHint) {
      if (Gmail.hasToken()) return token;
      if (!clientId) throw new GmailError('config', '还没有配置 Google 客户端 ID');
      if (location.protocol === 'file:') {
        throw new GmailError('config', 'Gmail 同步需要通过 http://localhost 或线上地址访问，不能直接双击打开文件');
      }
      await Gmail.loadGis();
      return new Promise((resolve, reject) => {
        const client = google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: SCOPE,
          prompt: '',
          login_hint: loginHint || undefined,
          callback: (resp) => {
            if (!resp || resp.error) {
              const denied = resp && resp.error === 'access_denied';
              reject(new GmailError(denied ? 'cancelled' : 'auth', denied ? '你取消了 Gmail 授权' : 'Gmail 授权失败：' + ((resp && (resp.error_description || resp.error)) || '未知错误')));
              return;
            }
            if (!google.accounts.oauth2.hasGrantedAllScopes(resp, SCOPE)) {
              reject(new GmailError('auth', '没有勾选“查看电子邮件”的权限，无法同步'));
              return;
            }
            token = resp.access_token;
            tokenExpiry = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
            resolve(token);
          },
          error_callback: (err) => {
            const type = err && err.type;
            if (type === 'popup_closed') reject(new GmailError('cancelled', '授权窗口已关闭，未完成同步'));
            else if (type === 'popup_failed_to_open') reject(new GmailError('auth', '授权窗口被浏览器拦截了，请允许本站弹出窗口后重试'));
            else reject(new GmailError('auth', 'Gmail 授权失败，请重试'));
          },
        });
        client.requestAccessToken();
      });
    },

    /** 调用 Gmail API；遇到限流或服务端错误时自动退避重试。 */
    async api(path, params, attempt) {
      const tries = attempt || 0;
      const url = new URL(API + path);
      Object.keys(params || {}).forEach((k) => {
        const v = params[k];
        if (v == null) return;
        (Array.isArray(v) ? v : [v]).forEach((x) => url.searchParams.append(k, x));
      });

      let res;
      try {
        res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
      } catch (_) {
        throw new GmailError('network', '无法连接 Gmail，请检查网络');
      }
      if (res.ok) return res.json();

      let body = null;
      try {
        body = await res.json();
      } catch (_) { /* 忽略 */ }
      const err = (body && body.error) || {};
      const reason = (err.errors && err.errors[0] && err.errors[0].reason) || err.status || '';
      const limited = res.status === 429 || /rateLimitExceeded/i.test(reason);

      if ((limited || res.status >= 500) && tries < 4) {
        await sleep(600 * Math.pow(2, tries) + Math.random() * 300);
        return Gmail.api(path, params, tries + 1);
      }
      if (res.status === 401) {
        token = '';
        throw new GmailError('auth', 'Gmail 登录已过期，请再点一次「更新邮件」', 401);
      }
      if (res.status === 403 && /accessNotConfigured|SERVICE_DISABLED/i.test(reason + ' ' + (err.message || ''))) {
        throw new GmailError('config', '这个 Google Cloud 项目还没有启用 Gmail API，请先在控制台启用', 403);
      }
      if (res.status === 403 && !limited) {
        throw new GmailError('auth', 'Gmail 拒绝了请求：' + (err.message || '权限不足'), 403);
      }
      throw new GmailError('api', 'Gmail 返回错误（' + res.status + '）：' + (err.message || '未知错误'), res.status);
    },

    getProfile() {
      return Gmail.api('profile');
    },

    /**
     * 拉取和一位老师往来的邮件。
     * knownIds 里的邮件已经在本地，不再重复请求详情。
     * 返回 { ids: 目前匹配到的全部 id, records: 新拉到的记录 }。
     */
    async fetchTeacher(addresses, knownIds, myAddr, phrase) {
      const refs = [];
      const have = new Set();
      const collect = async (q, max) => {
        let pageToken;
        let got = 0;
        do {
          // 把垃圾箱也查进来：老师的回复被误判为垃圾邮件并不少见
          const page = await Gmail.api('messages', { q, maxResults: Math.min(100, max), includeSpamTrash: 'true', pageToken });
          (page.messages || []).forEach((m) => {
            got++;
            if (!have.has(m.id)) {
              have.add(m.id);
              refs.push(m);
            }
          });
          pageToken = page.nextPageToken;
        } while (pageToken && got < max);
      };
      if (addresses.length) await collect(buildQuery(addresses), MAX_PER_TEACHER);
      const phraseQuery = buildPhraseQuery(phrase);
      if (phraseQuery) await collect(phraseQuery, 40);

      const need = refs.filter((r) => !knownIds.has(r.id));
      const metas = await pool(need, 5, async (r) => {
        try {
          return await Gmail.api('messages/' + encodeURIComponent(r.id), {
            format: 'metadata',
            metadataHeaders: ['Subject', 'From', 'Date'],
          });
        } catch (err) {
          if (err && err.status === 404) return null; // 列表之后被删掉了
          throw err;
        }
      });
      return {
        ids: refs.map((r) => r.id),
        records: metas.map((m) => toRecord(m, myAddr)).filter(Boolean),
      };
    },

    /**
     * 读取一封邮件的正文（纯文本）。只在使用者点「译」时调用，结果不写入本地存储。
     */
    async fetchBody(id) {
      const msg = await Gmail.api('messages/' + encodeURIComponent(id), { format: 'full' });
      const found = findBodyParts(msg.payload);

      const read = async (part) => {
        if (!part) return '';
        let data = part.body.data;
        if (!data && part.body.attachmentId) {
          // 正文很大时 Gmail 会把它当成“附件”单独返回
          const att = await Gmail.api('messages/' + encodeURIComponent(id) + '/attachments/' + encodeURIComponent(part.body.attachmentId));
          data = att.data;
        }
        if (!data) return '';
        const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(partHeader(part, 'content-type'));
        return decodeBytes(base64UrlBytes(data), charset && charset[1]);
      };

      const plain = await read(found.plain);
      if (plain.trim()) return plain;
      return htmlToText(await read(found.html));
    },

    /**
     * 生成“在 Gmail 中打开这封邮件”的链接。
     * 用会话 id 定位（Gmail 网页版的地址指向会话），authuser 保证打开的是授权的那个账号。
     */
    link(record, account) {
      const who = account ? '?authuser=' + encodeURIComponent(account) : 'u/0/';
      const box = record.spam ? 'spam' : 'all';
      return 'https://mail.google.com/mail/' + who + '#' + box + '/' + encodeURIComponent(record.threadId || record.id);
    },

    /**
     * 生成“在 Gmail 里写一封新邮件”的链接，收件人、标题、正文都已经填好。
     * 只是打开写信窗口，发不发、怎么改都由使用者自己决定；套磁助手没有发信权限。
     */
    composeUrl(to, subject, body, account) {
      const q = ['view=cm', 'fs=1'];
      if (account) q.unshift('authuser=' + encodeURIComponent(account));
      if (to) q.push('to=' + encodeURIComponent(to));
      if (subject) q.push('su=' + encodeURIComponent(subject));
      if (body) q.push('body=' + encodeURIComponent(body));
      return 'https://mail.google.com/mail/?' + q.join('&');
    },

    /** 断开连接：撤销当前令牌。 */
    signOut() {
      const old = token;
      token = '';
      tokenExpiry = 0;
      try {
        if (old && window.google && google.accounts && google.accounts.oauth2) google.accounts.oauth2.revoke(old);
      } catch (_) { /* 忽略 */ }
    },
  };

  window.TaociGmail = Gmail;
})();
