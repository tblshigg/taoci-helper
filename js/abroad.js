/*
 * 套磁助手 · 海外申请的业务逻辑（不碰界面）
 *
 * 院校检索、排名的显示规则、从邮件里判断“是否投递成功”和“可能有结果了”。
 * 院校数据在 data/universities.js。
 */
(function () {
  'use strict';

  const DATA = window.TAOCI_UNIS || { editions: {}, list: [] };

  const slug = (s) =>
    String(s || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

  /** 排名里的第一个数字，用来排序；没有排名的排到最后。 */
  function rankNum(rank) {
    const m = /^\d+/.exec(rank || '');
    return m ? Number(m[0]) : Infinity;
  }

  const unis = DATA.list.map((r) => {
    const u = { zh: r[0], en: r[1], country: r[2], qs: r[3] || '', usnews: r[4] || '', domain: r[5] || '', apply: r[6] || '', alias: r[7] || '' };
    u.id = slug(u.en);
    u.order = rankNum(u.qs);
    u.keyEn = u.en.toLowerCase();
    u.keyAll = (u.zh + ' ' + u.en + ' ' + u.alias + ' ' + u.country).toLowerCase();
    u.aliases = u.alias.toLowerCase().split(/\s+/).filter(Boolean);
    return u;
  });
  const byId = new Map(unis.map((u) => [u.id, u]));

  /** 按中文名、英文名、缩写检索院校。越靠前越像，其次按 QS 名次。 */
  function search(query, limit) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const words = q.split(/\s+/);
    const hits = [];
    unis.forEach((u) => {
      let score;
      if (u.zh === query.trim() || u.keyEn === q || u.aliases.indexOf(q) !== -1) score = 0;
      else if (u.zh.indexOf(q) === 0 || u.keyEn.indexOf(q) === 0) score = 1;
      else if (u.zh.indexOf(q) !== -1 || u.keyEn.indexOf(q) !== -1 || u.aliases.some((a) => a.indexOf(q) === 0)) score = 2;
      else if (words.every((w) => u.keyAll.indexOf(w) !== -1)) score = 3;
      else return;
      hits.push({ u, score });
    });
    hits.sort((a, b) => a.score - b.score || a.u.order - b.u.order || (a.u.usnews || 999) - (b.u.usnews || 999));
    return hits.slice(0, limit || 8).map((x) => x.u);
  }

  /** 使用者手动输入的学校名正好是库里的学校时，也认出来。 */
  function findByName(name) {
    const n = String(name || '').trim();
    if (!n) return null;
    const lower = n.toLowerCase();
    return unis.find((u) => u.zh === n || u.keyEn === lower) || null;
  }

  const isUS = (country) => /^(美国|美國|usa?|u\.s\.a?\.?|united states( of america)?|america)$/i.test(String(country || '').trim());

  /** “15” → “第 15 名”，“801-850” → “801–850 名”，“1401+” → “1401 名以后”。 */
  function rankText(rank) {
    if (!rank) return '无';
    if (/\+$/.test(rank)) return rank.slice(0, -1) + ' 名以后';
    if (rank.indexOf('-') !== -1) return rank.replace('-', '–') + ' 名';
    return '第 ' + rank + ' 名';
  }

  /**
   * 一份申请要显示哪些排名：QS 一定显示；美国的学校再加上 U.S. News。
   * 都没有上榜时 none 为 true，界面只显示一个“无”。
   */
  function rankings(t) {
    const us = isUS(t.country);
    const items = [{ key: 'qs', label: 'QS', edition: DATA.editions.qs || 'QS', value: t.qs || '' }];
    if (us) items.push({ key: 'usnews', label: 'U.S. News', edition: DATA.editions.usnews || 'U.S. News', value: t.usnews || '' });
    return { items, none: items.every((x) => !x.value), us };
  }

  /** 卡片上的一行排名：“QS 15 · U.S. News 7”，都没有就是“排名：无”。 */
  function rankLine(t) {
    const r = rankings(t);
    if (r.none) return '排名：无';
    return r.items.map((x) => x.label + ' ' + (x.value ? x.value.replace('-', '–') : '无')).join(' · ');
  }

  /* ---------- 录取结果 ---------- */

  const RESULTS = [
    { key: 'pending', label: '等待结果', tone: '' },
    { key: 'interview', label: '面试', tone: 'is-wait' },
    { key: 'offer', label: '录取', tone: 'is-good' },
    { key: 'waitlist', label: '候补', tone: 'is-wait' },
    { key: 'reject', label: '未录取', tone: 'is-bad' },
  ];
  const resultOf = (key) => RESULTS.find((r) => r.key === key) || RESULTS[0];

  /* ---------- 从邮件判断投递情况 ---------- */

  // 还没交完 / 催交材料：这类邮件里也常出现 submitted、received，要先排除
  const NOT_DONE = [
    /\bnot (yet )?(been )?(received|submitted|completed?)\b/i,
    /\b(haven'?t|have not|has not|hasn'?t) (yet )?(been )?(received|submitted|completed)\b/i,
    /\bincomplete\b/i,
    /\b(missing|outstanding) (documents?|materials?|items?|requirements?)\b/i,
    /\b(reminder|don'?t forget|deadline is approaching|finish (your|the) application|complete (your|the) application|start (your|an) application|continue (your|the) application)\b/i,
    /(尚未|还没有?|未)(提交|完成|收到)/,
    /applications? (received|submitted) (after|by|before|on or before)/i,
    /(补交|补充)(材料|文件)/,
  ];

  const CONFIRMED = [
    /\bapplications?\b.{0,50}\b(has|have|was|were|is|are)? ?(been )?(successfully )?(received|submitted)\b/i,
    /\b(received|submitted|processing|reviewing)\b.{0,30}\byour\b.{0,50}\bapplication\b/i,
    /\bthank(s| you) for (applying|submitting|your application|your interest and application)\b/i,
    /\bapplication (confirmation|acknowledge?ment|receipt|submission)\b/i,
    /\b(confirm|acknowledge)\w* (the )?(receipt|submission) of your\b.{0,50}\bapplication\b/i,
    /\bsuccessfully (submitted|applied)\b/i,
    /\bsubmission (confirmation|received|successful)\b/i,
    /申[请請].{0,16}(已|已经|已經|成功).{0,8}(提交|收到|受理|递交|遞交)/,
    /(已|成功)(收到|提交)了?(您|你)的?.{0,24}申[请請]/,
    /感[谢謝](您|你)的?(申[请請]|报名|報名)/,
    /出願.{0,16}(受け付け|受付|完了)/,
    /지원.{0,16}(접수|완료)/,
    /bewerbung.{0,50}(eingegangen|erhalten)|eingangsbestätigung/i,
    /candidature.{0,50}(bien été (reçue|enregistrée)|a été soumise)/i,
  ];

  const textOf = (e) => (e.subject || '') + '\n' + (e.snippet || '');
  const any = (list, text) => list.some((re) => re.test(text));

  /**
   * 这份申请投出去了没有：
   *   confirmed  收到了学校（或网申系统）的确认邮件，email 是那一封
   *   marked     使用者自己标记为已投递，但还没找到确认邮件
   *   none       未投递
   * emails 是 Store.emails() 返回的列表（带 dir）。
   */
  function submission(t, emails) {
    const incoming = emails.filter((e) => e.dir !== 'me').sort((a, b) => a.date - b.date);
    const hit = incoming.find((e) => {
      const text = textOf(e);
      return any(CONFIRMED, text) && !any(NOT_DONE, text);
    });
    if (hit) return { state: 'confirmed', email: hit };
    if (t.submitted) return { state: 'marked', at: t.submittedAt };
    return { state: 'none' };
  }

  // 可能和结果有关的邮件 → 建议把录取结果更新成什么（null 表示只提醒、不建议具体结果）
  const SIGNALS = [
    { result: 'reject', re: /\b(we (regret|are sorry) to inform|regret to (inform|advise)|unable to offer (you )?(a place|admission)|not (been )?(selected|successful)|unsuccessful)\b|很遗憾|很遺憾|未能录取|未獲錄取|未被录取/i },
    { result: 'waitlist', re: /\b(wait-?list(ed)?|waiting list)\b|候补|候補|等候名单/i },
    { result: 'interview', re: /\binterview (invitation|invite|request|schedule)\b|\binvit\w+ (you )?(to|for) (an? )?(online |video |virtual )?interview\b|面试(邀请|通知|安排)|面試(邀請|通知|安排)/i },
    { result: 'offer', re: /\b(offer of admission|admission offer|offer letter|(un)?conditional offer|pleased to (offer|inform)|delighted to (offer|inform)|you have been (admitted|accepted)|congratulations\b.{0,80}\b(admi|accept|offer))|录取通知|錄取通知|恭喜.{0,20}(录取|錄取)|预录取/i },
    { result: null, re: /\b((admissions?|application) decision|decision (is|has been|was) (now )?(made|available|ready|posted|reached)|(update|change) (to|on|regarding|in) your (application|admission)s? status|status (update|change)|view your (decision|status update))\b|申请结果|申請結果|录取结果|錄取結果/i },
  ];

  /**
   * 结果更新后才收到的来信里，最近一封“看起来和结果有关”的。
   * 返回 { email, result }，result 是建议的录取结果（可能为 null）；没有就返回 null。
   * 只做提醒，绝不自动修改录取结果。
   */
  function hint(t, emails) {
    const since = Math.max(t.resultAt || 0, t.hintAt || 0);
    const incoming = emails.filter((e) => e.dir !== 'me' && e.date > since).sort((a, b) => b.date - a.date);
    for (const e of incoming) {
      const text = textOf(e);
      const sig = SIGNALS.find((s) => s.re.test(text));
      if (!sig) continue;
      if (sig.result && sig.result === t.result) return null;
      return { email: e, result: sig.result };
    }
    return null;
  }

  /* ---------- 网申入口 ---------- */

  /** 没有保存网申地址时的兜底：搜索“学校 + 项目 + graduate application”。 */
  function searchUrl(t) {
    const u = byId.get(t.uniId);
    const name = u ? u.en : t.school;
    return 'https://www.google.com/search?q=' + encodeURIComponent([name, t.name, 'graduate application apply'].filter(Boolean).join(' '));
  }

  /**
   * 同步邮件时用来搜索的学校英文全名（按学校邮箱域名搜不到第三方网申系统发的信）。
   * 库里没有的学校，名字里有足够长的英文才用。
   */
  function mailPhrase(t) {
    const u = byId.get(t.uniId);
    if (u) return u.en;
    const latin = (t.school.match(/[A-Za-z][A-Za-z&.' -]{6,}/) || [''])[0].trim();
    return latin.split(/\s+/).length >= 2 ? latin : '';
  }

  /* ---------- 申请材料 ---------- */

  /** 新建申请时自带的清单。推荐信按人数拆开，方便分别打勾；使用者可以随意增删改。 */
  const MATERIALS = ['简历 / CV', '个人陈述 / 文书', '成绩单', '语言成绩（托福 / 雅思）', '推荐信 1', '推荐信 2', '推荐信 3', '申请费'];

  /** 材料准备到哪了：{ done, total, missing }，missing 是还没备齐的材料名称。 */
  function progress(t) {
    const list = (t && t.materials) || [];
    const missing = list.filter((m) => !m.done).map((m) => m.label);
    return { done: list.length - missing.length, total: list.length, missing };
  }

  /* ---------- 截止日期 ---------- */

  /** “2026-12-15” → 当地时间那一天零点的时间戳；格式不对返回 0。 */
  function deadlineTime(deadline) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(deadline || '');
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : 0;
  }

  /** 距离截止还有几天（今天截止是 0，已经过了是负数）；没有截止日期返回 null。 */
  function daysLeft(deadline, now) {
    const at = deadlineTime(deadline);
    if (!at) return null;
    const today = new Date(now || Date.now());
    today.setHours(0, 0, 0, 0);
    return Math.round((at - today.getTime()) / 86400000);
  }

  window.TaociAbroad = {
    EDITIONS: DATA.editions,
    RESULTS,
    count: unis.length,
    countries: Array.from(new Set(unis.map((u) => u.country))),
    byId: (id) => byId.get(id) || null,
    search,
    findByName,
    isUS,
    rankNum,
    rankText,
    rankings,
    rankLine,
    resultOf,
    submission,
    hint,
    searchUrl,
    mailPhrase,
    MATERIALS,
    progress,
    deadlineTime,
    daysLeft,
  };
})();
