/*
 * 套磁助手 · 邮件翻译
 *
 * 优先使用 Chrome 内置的 Translator API：翻译在本机完成，邮件内容不会离开浏览器，
 * 也不需要任何密钥。浏览器不支持时，由界面退回到“在 Google 翻译中打开”。
 */
(function () {
  'use strict';

  /** 可以选择的目标语言。code 是 Translator API 用的 BCP 47 代码，google 是 Google 翻译网址里的代码。 */
  const TARGETS = [
    { code: 'zh', label: '简体中文', google: 'zh-CN' },
    { code: 'zh-Hant', label: '繁體中文', google: 'zh-TW' },
    { code: 'en', label: 'English', google: 'en' },
    { code: 'ja', label: '日本語', google: 'ja' },
    { code: 'ko', label: '한국어', google: 'ko' },
  ];

  const NAMES = {
    zh: '简体中文',
    'zh-Hant': '繁体中文',
    en: '英语',
    ja: '日语',
    ko: '韩语',
    de: '德语',
    fr: '法语',
    es: '西班牙语',
    it: '意大利语',
    nl: '荷兰语',
    pt: '葡萄牙语',
    ru: '俄语',
  };

  const MAX_CHARS = 6000; // 一封邮件最多翻译这么多字符，超出的部分只提示不翻译

  class TranslateError extends Error {
    constructor(kind, message) {
      super(message || kind);
      this.name = 'TranslateError';
      this.kind = kind; // unsupported | unavailable | gesture | timeout | failed
    }
  }

  const hasApi = () => typeof self !== 'undefined' && 'Translator' in self && !!self.Translator;

  /** 给一个可能永远不返回的 Promise 加上时限。 */
  function withTimeout(promise, ms, kind) {
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new TranslateError(kind || 'timeout')), ms);
    });
    return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
  }

  /* ---------- 语言识别 ---------- */

  const STOPWORDS = {
    en: ['the', 'and', 'of', 'to', 'is', 'for', 'that', 'you', 'with', 'your', 'this', 'have', 'are', 'will', 'would', 'please', 'from'],
    de: ['der', 'die', 'und', 'das', 'ist', 'nicht', 'ich', 'sie', 'mit', 'für', 'eine', 'auf', 'wir', 'ihre', 'sehr', 'vielen', 'dank'],
    fr: ['le', 'la', 'les', 'et', 'des', 'est', 'vous', 'pour', 'que', 'dans', 'une', 'nous', 'votre', 'bien', 'merci', 'avec'],
    es: ['el', 'los', 'las', 'que', 'para', 'una', 'por', 'con', 'usted', 'es', 'del', 'muy', 'gracias', 'su', 'estimado'],
    it: ['il', 'che', 'per', 'una', 'con', 'non', 'sono', 'della', 'gli', 'grazie', 'di', 'gentile', 'questo'],
    nl: ['de', 'het', 'een', 'van', 'en', 'voor', 'niet', 'met', 'zijn', 'uw', 'ik', 'dat', 'geachte', 'bedankt'],
    pt: ['os', 'para', 'uma', 'com', 'não', 'você', 'obrigado', 'que', 'em', 'prezado', 'seu', 'está'],
  };

  // 只在繁体 / 只在简体里出现的常用字，用来区分两种中文
  const HANT = '這個們為來時會學國說對開關與過還進發經點樣麼請問謝談務實驗觀歷際聯絡錄資訊號碼';
  const HANS = '这个们为来时会学国说对开关与过还进发经点样么请问谢谈务实验观历际联络录资讯号码';

  /** 不依赖浏览器接口的语言猜测：先看文字系统，拉丁字母再看常用词。 */
  function guess(text) {
    const s = String(text || '').slice(0, 4000);
    const count = (re) => (s.match(re) || []).length;
    const han = count(/[一-鿿]/g);
    const kana = count(/[぀-ヿ]/g);
    const hangul = count(/[가-힯]/g);
    const cyrillic = count(/[Ѐ-ӿ]/g);
    const latin = count(/[A-Za-zÀ-ɏ]/g);
    if (!han && !kana && !hangul && !cyrillic && !latin) return '';

    // 一个汉字 / 假名 / 谚文的信息量大约相当于两三个拉丁字母
    const weight = 2.5;
    if (kana * weight * 3 > latin && kana * 8 > han) return 'ja';
    if (hangul * weight > latin && hangul > han) return 'ko';
    if (han * weight > latin) {
      let hant = 0;
      let hans = 0;
      for (const ch of s) {
        if (HANT.indexOf(ch) !== -1) hant++;
        else if (HANS.indexOf(ch) !== -1) hans++;
      }
      return hant > hans ? 'zh-Hant' : 'zh';
    }
    if (cyrillic > latin) return 'ru';

    const words = s.toLowerCase().match(/[a-zÀ-ɏ]+/g) || [];
    const seen = {};
    words.forEach((w) => {
      seen[w] = (seen[w] || 0) + 1;
    });
    let best = 'en';
    let bestScore = 0;
    Object.keys(STOPWORDS).forEach((lang) => {
      const score = STOPWORDS[lang].reduce((sum, w) => sum + (seen[w] || 0), 0);
      if (score > bestScore) {
        best = lang;
        bestScore = score;
      }
    });
    return best;
  }

  /** 识别语言：浏览器的 LanguageDetector 现成可用时用它，否则用上面的猜测。 */
  async function detect(text) {
    const fallback = guess(text);
    try {
      if (!('LanguageDetector' in self) || !self.LanguageDetector) return fallback;
      const state = await withTimeout(self.LanguageDetector.availability(), 2500);
      if (state !== 'available') return fallback;
      const detector = await withTimeout(self.LanguageDetector.create(), 4000);
      const found = await withTimeout(detector.detect(String(text).slice(0, 2000)), 4000);
      const top = found && found[0];
      if (!top || !top.detectedLanguage || top.detectedLanguage === 'und' || top.confidence < 0.5) return fallback;
      // 浏览器把简繁都报成 zh，沿用我们自己的判断
      if (top.detectedLanguage.slice(0, 2) === 'zh') return fallback.slice(0, 2) === 'zh' ? fallback : 'zh';
      return top.detectedLanguage;
    } catch (_) {
      return fallback;
    }
  }

  /** 两个语言代码是不是同一种语言（简体和繁体算两种）。 */
  function same(a, b) {
    if (!a || !b) return false;
    const norm = (x) => (x.slice(0, 2) === 'zh' ? (/hant|tw|hk|mo/i.test(x) ? 'zh-Hant' : 'zh') : x.slice(0, 2).toLowerCase());
    return norm(a) === norm(b);
  }

  /* ---------- 整理正文 ---------- */

  /** 去掉回复里引用的历史邮件，只留这一封新写的内容。 */
  function stripQuoted(text) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    const kept = [];
    let cut = false;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      const next = (lines[i + 1] || '').trim();
      const isMarker =
        /^-{2,}\s*(Original Message|Forwarded message|原始邮件|原始郵件|转发的邮件)\s*-{2,}$/i.test(t) ||
        /^On\s.{8,200}wrote:$/i.test(t) ||
        (/^On\s.{8,200}$/i.test(t) && /wrote:$/i.test(next) && next.length < 120) ||
        /^.{0,80}(于|於)\s?\d{4}\s?年.{2,80}(写道|寫道)[:：]$/.test(t) ||
        /^(在|於)\s?\d{4}.{4,100}(写道|寫道)[:：]$/.test(t) ||
        (/^(From|发件人|寄件者|Von|De)\s?[:：]\s?\S/i.test(t) &&
          lines.slice(i + 1, i + 5).some((l) => /^(Sent|Date|发送时间|发件时间|日期|时间|Gesendet|Envoyé)\s?[:：]/i.test(l.trim())));
      if (isMarker) {
        cut = true;
        break;
      }
      if (t.charAt(0) === '>') {
        cut = true;
        continue;
      }
      kept.push(lines[i]);
    }
    const out = kept.join('\n').trim();
    // 全是引用（比如逐段回复）时，宁可多翻也不要丢内容
    if (!out) return { text: String(text || '').trim(), cut: false };
    return { text: out, cut };
  }

  const isCjk = (ch) => /[　-ヿ一-鿿가-힯＀-￯]/.test(ch || '');

  /**
   * 把正文拆成一小段一小段再翻译。
   * 纯文本邮件常在 70 多个字符处硬换行：这样的段落先合并成一行，签名、地址之类的短行保持原样。
   * 返回 { units, seps, truncated }：units[i] 之后跟着 seps[i]。
   */
  function prepare(text, limit) {
    const max = limit || MAX_CHARS;
    const units = [];
    const seps = [];
    let used = 0;
    let truncated = false;

    const blocks = String(text || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t ]+$/gm, '')
      .split(/\n{2,}/);

    outer: for (const block of blocks) {
      const lines = block
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (!lines.length) continue;

      let parts = lines;
      if (lines.length > 1 && lines.slice(0, -1).every((l) => l.length >= 50)) {
        let joined = lines[0];
        for (let i = 1; i < lines.length; i++) {
          joined += (isCjk(joined.slice(-1)) && isCjk(lines[i].charAt(0)) ? '' : ' ') + lines[i];
        }
        parts = [joined];
      }

      for (let i = 0; i < parts.length; i++) {
        if (used + parts[i].length > max) {
          const room = max - used;
          if (room > 200) {
            units.push(parts[i].slice(0, room) + '…');
            seps.push('');
          }
          truncated = true;
          break outer;
        }
        used += parts[i].length;
        units.push(parts[i]);
        seps.push(i === parts.length - 1 ? '\n\n' : '\n');
      }
    }
    if (seps.length) seps[seps.length - 1] = '';
    return { units, seps, truncated };
  }

  /** 把 units 和 seps 重新拼回文本。out 比 units 短时只拼已有的部分。 */
  function join(units, seps) {
    let s = '';
    for (let i = 0; i < units.length; i++) s += units[i] + (i < units.length - 1 ? seps[i] || '\n' : '');
    return s;
  }

  /* ---------- 浏览器内置翻译 ---------- */

  const ready = new Map(); // 'en>zh' → Promise<Translator>
  let dead = false; // 接口存在但不响应（某些内嵌内核），之后不再重复等待

  /**
   * 取得某个语言对的翻译器。第一次用到某种语言时浏览器要下载语言模型，
   * 这一步要求“用户刚刚点击过”，所以要尽量在点击后马上调用。
   */
  function translator(from, to, onDownload) {
    const key = from + '>' + to;
    if (ready.has(key)) return ready.get(key);
    if (!hasApi() || dead) return Promise.reject(new TranslateError('unsupported'));

    const pair = { sourceLanguage: from, targetLanguage: to };
    const task = (async () => {
      let state;
      try {
        state = await withTimeout(self.Translator.availability(pair), 6000);
      } catch (err) {
        // 有些内核带着这个接口但并不能用（一直不返回），当作不支持
        if (err && err.kind === 'timeout') {
          dead = true;
          throw new TranslateError('unsupported');
        }
        throw new TranslateError('unavailable');
      }
      if (state === 'unavailable') throw new TranslateError('unavailable');

      let lastSign = Date.now();
      const options = Object.assign(
        {
          monitor(m) {
            m.addEventListener('downloadprogress', (e) => {
              lastSign = Date.now();
              if (onDownload) onDownload(typeof e.loaded === 'number' ? e.loaded : 0);
            });
          },
        },
        pair
      );

      // 模型已在本机时几乎立刻完成；需要下载时只要还有进度就一直等
      const idleLimit = state === 'available' ? 20000 : 90000;
      let watchdog;
      const stalled = new Promise((_, reject) => {
        watchdog = setInterval(() => {
          if (Date.now() - lastSign > idleLimit) reject(new TranslateError('timeout'));
        }, 1000);
      });
      try {
        return await Promise.race([self.Translator.create(options), stalled]);
      } catch (err) {
        if (err instanceof TranslateError) throw err;
        if (err && err.name === 'NotAllowedError') throw new TranslateError('gesture');
        if (err && err.name === 'NotSupportedError') throw new TranslateError('unavailable');
        throw new TranslateError('failed', err && err.message);
      } finally {
        clearInterval(watchdog);
      }
    })();

    ready.set(key, task);
    task.catch(() => ready.delete(key));
    return task;
  }

  /**
   * 逐段翻译。hooks：
   *   onDownload(0~1)  正在下载语言模型
   *   onUnit(已完成的译文数组)  每翻完一段调用一次
   *   alive()  返回 false 时中止（面板被关掉了）
   */
  async function translate(units, from, to, hooks) {
    const hk = hooks || {};
    const tr = await translator(from, to, hk.onDownload);
    const out = [];
    for (const unit of units) {
      if (hk.alive && !hk.alive()) break;
      let piece = unit;
      if (/\S/.test(unit)) {
        try {
          piece = await withTimeout(tr.translate(unit), 45000);
        } catch (err) {
          if (err instanceof TranslateError) throw err;
          throw new TranslateError('failed', err && err.message);
        }
      }
      out.push(piece);
      if (hk.onUnit) hk.onUnit(out.slice());
    }
    return out;
  }

  /** “在 Google 翻译中打开”的网址。网址长度有限，过长的正文只带开头一段。 */
  function googleUrl(text, to) {
    const target = (TARGETS.find((x) => x.code === to) || TARGETS[0]).google;
    let body = String(text || '').slice(0, 4500);
    while (encodeURIComponent(body).length > 7000 && body.length > 200) body = body.slice(0, Math.floor(body.length * 0.85));
    return 'https://translate.google.com/?sl=auto&tl=' + target + '&op=translate&text=' + encodeURIComponent(body);
  }

  window.TaociTranslate = {
    TARGETS,
    TranslateError,
    MAX_CHARS,
    hasApi,
    guess,
    detect,
    same,
    stripQuoted,
    prepare,
    join,
    translator,
    translate,
    googleUrl,
    langName: (code) => NAMES[code] || NAMES[String(code || '').slice(0, 2)] || code || '未知语言',
    targetLabel: (code) => (TARGETS.find((x) => x.code === code) || TARGETS[0]).label,
  };
})();
