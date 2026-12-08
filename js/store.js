/*
 * 套磁助手 · 数据层
 *
 * 所有数据（老师、邮件记录、设置）都保存在浏览器的 localStorage 里，
 * 不会上传到任何服务器。Gmail 的访问令牌不在这里保存。
 */
(function () {
  'use strict';

  const KEY = 'taoci.data.v1';

  const MODES = {
    baoyan: {
      key: 'baoyan',
      label: '保研套磁',
      short: '保研',
      tag: '推免 · 夏令营 · 预推免',
      desc: '联系心仪院校的导师，为保研提前铺路。',
    },
    phd: {
      key: 'phd',
      label: '博士套磁',
      short: '博士',
      tag: '申请考核 · 硕博连读 · 直博',
      desc: '寻找研究方向契合的博士生导师。',
    },
    // kind 为 apply 的类型记录的是“一份申请”而不是“一位老师”，界面和字段都不同
    abroad: {
      key: 'abroad',
      kind: 'apply',
      label: '海外申请',
      short: '海外',
      tag: '选校 · 排名 · 网申 · 录取结果',
      desc: '管理中国大陆以外院校的研究生申请进度。',
    },
  };

  /** 录取结果的可选值（海外申请）。 */
  const RESULTS = ['pending', 'interview', 'offer', 'waitlist', 'reject'];
  const APPLY_SORTS = ['recent', 'deadline', 'qs', 'created'];
  const TRANSLATE_TARGETS = ['zh', 'zh-Hant', 'en', 'ja', 'ko'];
  /** 套磁进展（保研 / 博士）：空字符串表示还没有定论。 */
  const STAGES = ['', 'interested', 'interview', 'accepted', 'declined'];
  /** 发信后多少天没回复就提醒跟进；0 表示不提醒。 */
  const FOLLOW_UP_DAYS = [0, 3, 5, 7, 10, 14];
  const MAX_MATERIALS = 40;
  /** 选校档位（海外申请）：冲刺 / 主申 / 保底；空字符串表示还没分。 */
  const TIERS = ['', 'reach', 'match', 'safety'];
  /** 外观：auto 跟随系统。 */
  const THEMES = ['auto', 'light', 'dark'];

  const blankProfile = () => ({ name: '', school: '', major: '' });

  const DEFAULT_SETTINGS = {
    clientId: '', // 使用者自己填写的 Google OAuth 客户端 ID
    gmailAddress: '', // 最近一次授权的 Gmail 账号，用来生成跳转链接
    lastSyncAt: 0,
    teacherSort: 'recent', // recent：最近联系在前；created：按添加顺序
    emailSort: 'asc', // asc：从早到晚；desc：从晚到早
    applySort: 'recent', // 海外申请列表：recent / deadline / qs / created
    translateTo: 'zh', // 邮件翻译的目标语言
    followUpDays: 7, // 发信后几天没回复就提醒跟进；0 表示不提醒
    profile: blankProfile(), // 使用者自己的姓名、学校、专业，只用来填邮件模板
    theme: 'auto', // 外观：auto / light / dark
    glass: 'on', // 玻璃效果：on 标准；off 减弱（面板不透明，旧电脑更流畅）
    lastBackupAt: 0, // 最近一次导出备份的时间，用来提醒“该备份了”
  };

  const listeners = new Set();

  /* ---------- 基础工具 ---------- */

  const str = (v, max) => (v == null ? '' : String(v)).slice(0, max || 2000);
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const uid = (prefix) => (prefix || '') + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const byDate = (a, b) => a.date - b.date || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  /** 把“a@x.com, b@y.com”拆成小写地址数组（一位老师可以有多个邮箱）。 */
  function splitEmails(value) {
    return String(value || '')
      .split(/[\s,;，；、]+/)
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
  }

  /** 发件地址是否属于这组地址。组里的项可以是完整邮箱，也可以只是域名（stanford.edu 同时匹配它的子域名）。 */
  function matchAddr(addr, patterns) {
    if (!addr) return false;
    const domain = addr.slice(addr.lastIndexOf('@') + 1);
    return patterns.some((p) => (p.indexOf('@') !== -1 ? p === addr : domain === p || domain.endsWith('.' + p)));
  }

  /** 一封邮件是谁发的：teacher（老师 / 学校）/ me / other。Gmail 记录按当前邮箱实时判断。 */
  function dirOf(email, teacherAddrs) {
    if (email.source !== 'gmail') return email.dir; // 手动记录和示例数据：记录时就定好了
    if (email.sent) return 'me';
    return matchAddr(email.fromAddr, teacherAddrs) ? 'teacher' : 'other';
  }

  /** 排名只接受“15”“801-850”“1401+”这几种写法，其他一律当作没有。 */
  function rank(v) {
    const s = str(v, 20).replace(/[=#＝\s]/g, '').replace(/[–—~～]/g, '-');
    return /^\d{1,4}(-\d{1,4}|\+)?$/.test(s) ? s : '';
  }

  const httpUrl = (v) => {
    const s = str(v, 2000).trim();
    return /^https?:\/\//i.test(s) ? s : ''; // 只允许 http(s)，防止 javascript: 链接
  };

  /* ---------- 读取与校验 ---------- */

  function blank() {
    return { version: 1, teachers: [], emails: {}, settings: Object.assign({}, DEFAULT_SETTINGS, { profile: blankProfile() }) };
  }

  /** 申请材料清单：[{ id, label, done }]。空标签丢掉，id 缺失或重复时重新生成。 */
  function normMaterials(list) {
    const seen = new Set();
    const out = [];
    (Array.isArray(list) ? list : []).forEach((m) => {
      if (!m || typeof m !== 'object' || out.length >= MAX_MATERIALS) return;
      const label = str(m.label, 80).trim();
      if (!label) return;
      let id = str(m.id, 40);
      if (!id || seen.has(id)) id = uid('c_');
      seen.add(id);
      out.push({ id, label, done: !!m.done });
    });
    return out;
  }

  function normTeacher(t) {
    if (!t || typeof t !== 'object' || t.id == null) return null;
    const createdAt = num(t.createdAt) || Date.now();
    return {
      id: str(t.id, 100),
      mode: MODES[t.mode] ? t.mode : 'baoyan',
      school: str(t.school, 200).trim(),
      name: str(t.name, 200).trim(),
      email: str(t.email, 500).trim(),
      research: str(t.research, 500).trim(),
      note: str(t.note, 5000).trim(),
      starred: !!t.starred,
      createdAt,
      updatedAt: num(t.updatedAt) || createdAt,
      syncedAt: num(t.syncedAt),
      unseen: Math.max(0, num(t.unseen)),
      sample: !!t.sample, // 示例数据：不参与 Gmail 同步，可以一键清除
      // 套磁进展（保研 / 博士）
      stage: STAGES.indexOf(t.stage) !== -1 ? t.stage : '',
      stageAt: num(t.stageAt),
      // 日程：面试、夏令营、宣讲会等（三种类型都能用）。eventAt 为 0 表示没有安排
      eventAt: num(t.eventAt) > 0 ? num(t.eventAt) : 0,
      eventLabel: num(t.eventAt) > 0 ? str(t.eventLabel, 40).trim() : '',
      // 以下只有海外申请用到：school 是学校，name 是申请项目，email 是学校的邮箱域名
      uniId: str(t.uniId, 80),
      country: str(t.country, 60).trim(),
      qs: rank(t.qs),
      usnews: rank(t.usnews),
      applyUrl: httpUrl(t.applyUrl),
      deadline: /^\d{4}-\d{2}-\d{2}$/.test(t.deadline) ? t.deadline : '',
      result: RESULTS.indexOf(t.result) !== -1 ? t.result : 'pending',
      resultAt: num(t.resultAt),
      submitted: !!t.submitted,
      submittedAt: num(t.submittedAt),
      hintAt: num(t.hintAt),
      tier: TIERS.indexOf(t.tier) !== -1 ? t.tier : '',
      materials: normMaterials(t.materials),
    };
  }

  function normEmail(e) {
    if (!e || typeof e !== 'object' || e.id == null) return null;
    const link = e.link;
    return {
      id: str(e.id, 200),
      source: e.source === 'manual' || e.source === 'sample' ? e.source : 'gmail',
      subject: str(e.subject, 1000),
      snippet: str(e.snippet, 1000),
      date: num(e.date),
      starred: !!e.starred,
      // Gmail 记录
      threadId: str(e.threadId, 200),
      fromAddr: str(e.fromAddr, 320).toLowerCase(),
      fromName: str(e.fromName, 320),
      sent: !!e.sent,
      spam: !!e.spam,
      // 手动记录 / 示例数据
      dir: e.dir === 'teacher' ? 'teacher' : 'me',
      link: httpUrl(link),
    };
  }

  /** 导入的备份和本地数据都走这里，保证结构可信。 */
  function normalize(raw) {
    const out = blank();
    if (!raw || typeof raw !== 'object') return out;

    const seen = new Set();
    (Array.isArray(raw.teachers) ? raw.teachers : []).forEach((item) => {
      const t = normTeacher(item);
      if (t && !seen.has(t.id)) {
        seen.add(t.id);
        out.teachers.push(t);
      }
    });

    const emails = raw.emails && typeof raw.emails === 'object' ? raw.emails : {};
    out.teachers.forEach((t) => {
      const list = Array.isArray(emails[t.id]) ? emails[t.id] : [];
      const ids = new Set();
      const clean = [];
      list.forEach((item) => {
        const e = normEmail(item);
        if (e && !ids.has(e.id)) {
          ids.add(e.id);
          clean.push(e);
        }
      });
      if (clean.length) out.emails[t.id] = clean.sort(byDate);
    });

    const s = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
    out.settings.clientId = str(s.clientId, 300).trim();
    out.settings.gmailAddress = str(s.gmailAddress, 320).trim().toLowerCase();
    out.settings.lastSyncAt = num(s.lastSyncAt);
    out.settings.teacherSort = s.teacherSort === 'created' ? 'created' : 'recent';
    out.settings.emailSort = s.emailSort === 'desc' ? 'desc' : 'asc';
    out.settings.applySort = APPLY_SORTS.indexOf(s.applySort) !== -1 ? s.applySort : 'recent';
    out.settings.translateTo = TRANSLATE_TARGETS.indexOf(s.translateTo) !== -1 ? s.translateTo : 'zh';
    out.settings.followUpDays = typeof s.followUpDays === 'number' && FOLLOW_UP_DAYS.indexOf(s.followUpDays) !== -1 ? s.followUpDays : 7;
    const p = s.profile && typeof s.profile === 'object' ? s.profile : {};
    out.settings.profile = { name: str(p.name, 60).trim(), school: str(p.school, 100).trim(), major: str(p.major, 100).trim() };
    out.settings.theme = THEMES.indexOf(s.theme) !== -1 ? s.theme : 'auto';
    out.settings.glass = s.glass === 'off' ? 'off' : 'on';
    out.settings.lastBackupAt = num(s.lastBackupAt);
    return out;
  }

  function load() {
    let raw = null;
    try {
      raw = localStorage.getItem(KEY);
      return raw ? normalize(JSON.parse(raw)) : blank();
    } catch (err) {
      console.warn('[套磁助手] 读取本地数据失败', err);
      // 数据损坏时留一份原文，避免被后续保存直接覆盖
      try {
        if (raw) localStorage.setItem(KEY + '.broken', raw);
      } catch (_) { /* 忽略 */ }
      return blank();
    }
  }

  let state = load();

  // 列表每次刷新都要算每条记录的邮件统计，这里把结果缓存起来；任何一次保存都会清空缓存
  const emailCache = new Map();
  const statsCache = new Map();
  function dropCache() {
    emailCache.clear();
    statsCache.clear();
  }

  function emit() {
    listeners.forEach((fn) => {
      try {
        fn();
      } catch (err) {
        console.error(err);
      }
    });
  }

  function save() {
    dropCache();
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch (err) {
      console.error('[套磁助手] 保存失败', err);
      window.dispatchEvent(new CustomEvent('taoci:save-error'));
    }
    emit();
  }

  // 多个标签页同时打开时保持一致
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) {
      state = load();
      dropCache();
      emit();
    }
  });

  /* ---------- 对外接口 ---------- */

  const Store = {
    MODES,
    RESULTS,
    APPLY_SORTS,
    STAGES,
    FOLLOW_UP_DAYS,
    MAX_MATERIALS,
    THEMES,
    TIERS,
    splitEmails,
    kindOf: (mode) => (MODES[mode] && MODES[mode].kind) || 'teacher',

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    /* 设置 */
    settings() {
      return state.settings;
    },
    setSettings(patch) {
      Object.assign(state.settings, patch);
      save();
    },

    /* 老师 */
    teachers(mode) {
      return state.teachers.filter((t) => t.mode === mode);
    },
    allTeachers() {
      return state.teachers.slice();
    },
    teacher(id) {
      return state.teachers.find((t) => t.id === id) || null;
    },
    addTeacher(mode, fields) {
      const now = Date.now();
      const t = normTeacher(Object.assign({}, fields, { id: uid('t_'), mode, createdAt: now, updatedAt: now }));
      state.teachers.push(t);
      save();
      return t;
    },
    updateTeacher(id, fields) {
      const t = Store.teacher(id);
      if (!t) return null;
      // 合并后整体重新校验一遍；id、类型、创建时间不允许改
      const next = normTeacher(Object.assign({}, t, fields, { id: t.id, mode: t.mode, createdAt: t.createdAt, updatedAt: Date.now() }));
      Object.assign(t, next);
      save();
      return t;
    },
    toggleTeacherStar(id) {
      const t = Store.teacher(id);
      if (!t) return;
      t.starred = !t.starred;
      save();
    },
    /** 一次添加多条记录（批量导入），只保存一次。返回新增的记录。 */
    addTeachers(mode, list) {
      const now = Date.now();
      const added = [];
      (Array.isArray(list) ? list : []).forEach((fields, i) => {
        // 时间依次错开 1 毫秒，按添加顺序排序时保持粘贴时的先后
        const t = normTeacher(Object.assign({}, fields, { id: uid('t_'), mode, createdAt: now + i, updatedAt: now + i }));
        if (!t) return;
        state.teachers.push(t);
        added.push(t);
      });
      if (added.length) save();
      return added;
    },
    /**
     * 删除一条记录，同时删除和它有关的全部邮件记录。
     * 返回一份快照，交给 restoreTeacher 可以原样放回去（用来做“撤销”）。
     */
    deleteTeacher(id) {
      const index = state.teachers.findIndex((t) => t.id === id);
      if (index === -1) return null;
      const snapshot = { teacher: state.teachers[index], emails: state.emails[id] || null, index };
      state.teachers.splice(index, 1);
      delete state.emails[id];
      save();
      return snapshot;
    },
    restoreTeacher(snapshot) {
      if (!snapshot || !snapshot.teacher || Store.teacher(snapshot.teacher.id)) return false;
      state.teachers.splice(Math.min(snapshot.index, state.teachers.length), 0, snapshot.teacher);
      if (snapshot.emails) state.emails[snapshot.teacher.id] = snapshot.emails;
      save();
      return true;
    },
    markSeen(id) {
      const t = Store.teacher(id);
      if (t && t.unseen) {
        t.unseen = 0;
        save();
      }
    },

    /* 示例数据：带 sample 标记，和使用者自己的记录分得开，可以整体清除 */

    sampleCount() {
      return state.teachers.filter((t) => t.sample).length;
    },
    /** items：[{ mode, fields, emails }]，emails 里每封要有 subject、date、dir。 */
    addSample(items) {
      let n = 0;
      (Array.isArray(items) ? items : []).forEach((item) => {
        const now = Date.now();
        const t = normTeacher(Object.assign({}, item.fields, { id: uid('s_'), mode: item.mode, sample: true, createdAt: num(item.createdAt) || now, updatedAt: now }));
        if (!t) return;
        state.teachers.push(t);
        const list = (item.emails || [])
          .map((e) => normEmail(Object.assign({}, e, { id: uid('e_'), source: 'sample' })))
          .filter(Boolean)
          .sort(byDate);
        if (list.length) state.emails[t.id] = list;
        n++;
      });
      if (n) save();
      return n;
    },
    clearSample() {
      const ids = state.teachers.filter((t) => t.sample).map((t) => t.id);
      if (!ids.length) return 0;
      state.teachers = state.teachers.filter((t) => !t.sample);
      ids.forEach((id) => delete state.emails[id]);
      save();
      return ids.length;
    },

    /* 邮件记录 */

    /**
     * 按时间从早到晚返回，每条带上实时计算的 dir（teacher / me / other）。
     * 返回的数组是新的，可以随意排序；里面的邮件对象是共用的，只读，不要改。
     */
    emails(teacherId) {
      let list = emailCache.get(teacherId);
      if (!list) {
        const t = Store.teacher(teacherId);
        const addrs = t ? splitEmails(t.email) : [];
        list = (state.emails[teacherId] || []).map((e) => Object.freeze(Object.assign({}, e, { dir: dirOf(e, addrs) })));
        emailCache.set(teacherId, list);
      }
      return list.slice();
    },
    /** 一条记录的邮件统计。结果是共用的，只读。 */
    stats(teacherId) {
      const cached = statsCache.get(teacherId);
      if (cached) return cached;
      // last：最后一封邮件；lastTalk：最后一封“老师或我”发的邮件（第三方的抄送不算回复）
      const out = { total: 0, teacher: 0, me: 0, starred: 0, last: null, lastTalk: null };
      statsCache.set(teacherId, out);
      Store.emails(teacherId).forEach((e) => {
        out.total++;
        if (e.dir === 'teacher') out.teacher++;
        else if (e.dir === 'me') out.me++;
        if (e.starred) out.starred++;
        if (!out.last || e.date >= out.last.date) out.last = e;
        if (e.dir !== 'other' && (!out.lastTalk || e.date >= out.lastTalk.date)) out.lastTalk = e;
      });
      return out;
    },
    toggleEmailStar(teacherId, emailId) {
      const e = (state.emails[teacherId] || []).find((x) => x.id === emailId);
      if (!e) return;
      e.starred = !e.starred;
      save();
    },
    addManualEmail(teacherId, fields) {
      if (!Store.teacher(teacherId)) return null;
      const e = normEmail(Object.assign({}, fields, { id: uid('m_'), source: 'manual' }));
      const list = state.emails[teacherId] || (state.emails[teacherId] = []);
      list.push(e);
      list.sort(byDate);
      save();
      return e;
    },
    deleteEmail(teacherId, emailId) {
      const list = state.emails[teacherId];
      if (!list) return;
      state.emails[teacherId] = list.filter((e) => e.id !== emailId);
      save();
    },

    /**
     * 把一次 Gmail 同步的结果合并进来。
     * liveIds：Gmail 里目前匹配到的全部邮件 id；fresh：本次新拉取到的记录。
     * 已有记录保留星标；Gmail 里已经不存在的记录会被移除；手动记录不受影响。
     */
    applyGmail(teacherId, liveIds, fresh, isViewing) {
      const t = Store.teacher(teacherId);
      if (!t) return { added: 0, fromTeacher: 0 };
      const addrs = splitEmails(t.email);
      const prev = state.emails[teacherId] || [];
      const prevIds = new Set(prev.map((e) => e.id));
      const live = new Set(liveIds);
      const freshById = new Map(fresh.map((e) => [e.id, e]));
      const next = [];
      let added = 0;
      let fromTeacher = 0;

      prev.forEach((e) => {
        if (e.source !== 'gmail') {
          next.push(e);
          return;
        }
        if (!live.has(e.id)) return;
        const f = freshById.get(e.id);
        next.push(f ? Object.assign(normEmail(f), { starred: e.starred }) : e);
      });
      fresh.forEach((f) => {
        if (prevIds.has(f.id)) return;
        const e = normEmail(f);
        if (!e) return;
        next.push(e);
        added++;
        if (dirOf(e, addrs) === 'teacher') fromTeacher++;
      });

      next.sort(byDate);
      if (next.length) state.emails[teacherId] = next;
      else delete state.emails[teacherId];

      // 首次同步不提示“新回复”，否则所有历史邮件都会被算作新的
      if (t.syncedAt && fromTeacher && !isViewing) t.unseen += fromTeacher;
      t.syncedAt = Date.now();
      save();
      return { added, fromTeacher };
    },

    /* 备份 */
    exportJSON() {
      return JSON.stringify(Object.assign({ app: 'taoci-helper', exportedAt: new Date().toISOString() }, state), null, 2);
    },
    importJSON(text) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (_) {
        throw new Error('这不是有效的 JSON 文件');
      }
      if (!parsed || !Array.isArray(parsed.teachers)) throw new Error('文件里没有找到套磁助手的数据');
      const next = normalize(parsed);
      if (!next.settings.clientId) next.settings.clientId = state.settings.clientId;
      // 外观是这台设备上的偏好，不跟着备份走
      next.settings.theme = state.settings.theme;
      next.settings.glass = state.settings.glass;
      state = next;
      save();
      return state.teachers.length;
    },
  };

  window.TaociStore = Store;
})();
