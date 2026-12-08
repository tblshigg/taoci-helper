/*
 * 套磁助手 · 界面层
 *
 * 路由用地址栏的 hash：
 *   #/                首页，选择保研套磁 / 博士套磁 / 海外申请
 *   #/baoyan          保研套磁的老师列表
 *   #/baoyan/<id>     某位老师的邮件往来
 *   #/abroad/<id>     某一份海外申请
 *
 * 保研和博士记录的是“老师”，海外申请记录的是“申请”（Store.kindOf 返回 teacher / apply），
 * 两者共用同一套列表、详情和邮件往来，只是字段和文案不同。
 */
(function () {
  'use strict';

  const Store = window.TaociStore;
  const Gmail = window.TaociGmail;
  const Abroad = window.TaociAbroad;
  const Translate = window.TaociTranslate;
  const Templates = window.TaociTemplates;
  const Exporter = window.TaociExport;
  const Sample = window.TaociSample;
  const CONFIG = window.TAOCI_CONFIG || {};
  const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
  const DOMAIN_RE = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
  const RANK_RE = /^\d{1,4}(\s*[-–—~]\s*\d{1,4}|\s*\+)?$/;

  const $app = document.getElementById('app');
  const $toasts = document.getElementById('toasts');

  const ui = { mode: null, teacherId: null, search: '', filter: 'all', syncing: false, progress: '', checking: null };
  let shell = null; // 工作区里需要反复更新的节点
  let shownTeacherId = null;

  /* ---------- 两种记录各自的文案 ---------- */

  const WORDS = {
    teacher: {
      add: '添加老师',
      search: '搜索学校、姓名、方向',
      searchLabel: '搜索老师',
      starred: '重点老师',
      rest: '其他老师',
      all: '全部老师',
      none: '还没有老师',
      noneHint: '点「添加老师」（手机上是右下角的加号），记录第一位想联系的导师。',
      noMatch: '没有找到匹配的老师',
      pick: '选择一位老师',
      pickHint: '点击左侧的老师，查看你们之间的全部邮件往来。',
      first: '从添加第一位老师开始',
      firstHint: '填好学校、姓名和工作邮箱，就能把和这位老师的邮件汇总到一起。',
      who: '老师',
      whoTitle: '老师发来的邮件',
      manualFrom: '老师发来的',
      recent: '最近联系',
    },
    apply: {
      add: '添加申请',
      search: '搜索学校、项目、国家',
      searchLabel: '搜索申请',
      starred: '重点申请',
      rest: '其他申请',
      all: '全部申请',
      none: '还没有申请',
      noneHint: '点「添加申请」（手机上是右下角的加号），选一所学校，排名会自动记下来。',
      noMatch: '没有找到匹配的申请',
      pick: '选择一份申请',
      pickHint: '点击左侧的学校，查看排名、网申入口、投递情况和录取结果。',
      first: '从添加第一份申请开始',
      firstHint: '选好学校和项目，QS 排名会自动记录；美国的学校还会带上 U.S. News 排名。',
      who: '学校',
      whoTitle: '学校发来的邮件',
      manualFrom: '学校发来的',
      recent: '最近动态',
    },
  };
  const kindOf = (mode) => Store.kindOf(mode);
  const wordsFor = (mode) => WORDS[kindOf(mode)];

  /** 套磁进展：这位老师那边现在是什么态度。key 为空表示还没有定论。 */
  const STAGES = [
    { key: '', label: '还没定', tone: '' },
    { key: 'interested', label: '有意向', tone: 'is-good' },
    { key: 'interview', label: '约了面试', tone: 'is-wait' },
    { key: 'accepted', label: '确定接收', tone: 'is-good' },
    { key: 'declined', label: '没有名额', tone: 'is-bad' },
  ];
  const stageOf = (key) => STAGES.find((s) => s.key === key) || STAGES[0];

  /** 选校档位（海外申请）：按录取把握分成冲刺 / 主申 / 保底。key 为空表示还没分。 */
  const TIERS = [
    { key: '', label: '未分档', tone: '' },
    { key: 'reach', label: '冲刺', tone: 'is-wait' },
    { key: 'match', label: '主申', tone: 'is-good' },
    { key: 'safety', label: '保底', tone: '' },
  ];
  const tierOf = (key) => TIERS.find((x) => x.key === key) || TIERS[0];
  const tierTag = (t) => (t.tier ? h('span', { class: 'tag' + (t.tier === 'reach' ? ' is-warn' : t.tier === 'match' ? ' is-good' : ''), title: '选校档位' }, tierOf(t.tier).label) : null);

  /** 日程可以按对方所在地的时间填写，再换算成本地时间。id 是 IANA 时区名，空表示本地。 */
  const ZONES = [
    { id: '', label: '我这里的时间' },
    { id: 'Asia/Shanghai', label: '北京 / 香港 / 新加坡' },
    { id: 'Asia/Tokyo', label: '东京 / 首尔' },
    { id: 'Europe/London', label: '伦敦' },
    { id: 'Europe/Paris', label: '巴黎 / 柏林 / 阿姆斯特丹' },
    { id: 'America/New_York', label: '美国东部（纽约、波士顿）' },
    { id: 'America/Chicago', label: '美国中部（芝加哥）' },
    { id: 'America/Los_Angeles', label: '美国西部（洛杉矶、旧金山）' },
    { id: 'Australia/Sydney', label: '悉尼 / 墨尔本' },
  ];

  /**
   * “某个时区的 2026-12-14T10:00” → 时间戳。zone 为空按本地时间算。
   * 做法：先假设这个钟点就是 UTC，看它在那个时区显示成几点，差多少就往回拨多少；
   * 拨完再算一次，跨夏令时切换的那几个小时也能对上。
   */
  function zonedTime(value, zone) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || '');
    if (!m) return NaN;
    if (!zone) return new Date(value).getTime();
    const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    try {
      const fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
      const shown = (ts) => {
        const p = {};
        fmt.formatToParts(ts).forEach((x) => (p[x.type] = x.value));
        return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
      };
      const first = wall - (shown(wall) - wall);
      return wall - (shown(first) - first);
    } catch (_) {
      return new Date(value).getTime(); // 浏览器不认识这个时区：当成本地时间
    }
  }

  /** 列表上方的状态筛选。key 对应 statusOf / applyStatus 返回的 key。 */
  const FILTERS = {
    teacher: [
      { key: 'all', label: '全部' },
      { key: 'follow', label: '该跟进' },
      { key: 'waiting', label: '等回复' },
      { key: 'replied', label: '已回复' },
      { key: 'none', label: '未联系' },
    ],
    apply: [
      { key: 'all', label: '全部' },
      { key: 'todo', label: '未投递' },
      { key: 'submitted', label: '已投递' },
      { key: 'decided', label: '有结果' },
    ],
  };

  /* ====================================================================
   * 小工具
   * ==================================================================== */

  /** 创建元素。文本一律走 textContent，不拼 HTML，所以邮件标题等外部内容是安全的。 */
  function h(tag, attrs) {
    const el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => {
        const v = attrs[k];
        if (v == null) return;
        if (k === 'class') el.className = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k in el) el[k] = v;
        else if (v !== false) el.setAttribute(k, v === true ? '' : v);
      });
    }
    for (let i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }

  function append(el, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) {
      kid.forEach((k) => append(el, k));
      return;
    }
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }

  const ICONS = {
    star: '<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5M4 4v3.5h3.5M4 13a8 8 0 0 0 14.6 4.5M20 20v-3.5h-3.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4"/>',
    sliders: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h9M17 18h3"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="15" cy="18" r="2"/>',
    back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    external: '<path d="M14 5h5v5M19 5l-8 8M11 7H6v11h11v-5"/>',
    mail: '<path d="M4 6h16v12H4zM4 7.5l8 6 8-6"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.6-4.6"/>',
    sort: '<path d="M7 5v14M7 19l-3-3M7 19l3-3M17 19V5M17 5l-3 3M17 5l3 3"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    calendar: '<rect x="4" y="5.5" width="16" height="14.5" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5s1.2-6.1 3.8-8.5z"/>',
    download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  };

  function icon(name) {
    const t = document.createElement('template');
    t.innerHTML =
      '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      ICONS[name] +
      '</svg>';
    return t.content.firstChild;
  }

  function iconBtn(name, label, onclick, extraClass) {
    return h('button', { class: 'icon-btn' + (extraClass ? ' ' + extraClass : ''), type: 'button', title: label, 'aria-label': label, onclick }, icon(name));
  }

  function starBtn(on, labelOn, labelOff, onclick) {
    const btn = iconBtn('star', on ? labelOn : labelOff, onclick, 'star' + (on ? ' is-on' : ''));
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    return btn;
  }

  const chip = (text, tone) => h('span', { class: 'chip' + (tone ? ' ' + tone : '') }, text);
  const clip = (text, max) => (text.length > max ? text.slice(0, max - 1) + '…' : text);
  const linkBtn = (label, onclick) => h('button', { class: 'btn-link', type: 'button', onclick }, label);
  const sampleTag = (t) => (t.sample ? h('span', { class: 'tag', title: '示例数据，可以在设置里一键清除' }, '示例') : null);

  /** 让浏览器把一段文字存成文件。 */
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const todayStamp = () => {
    const d = new Date();
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
  };

  /* ---------- 时间 ---------- */

  const DAY = 86400000;
  const pad = (n) => String(n).padStart(2, '0');
  const dayStart = (ts) => {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const daysAgo = (ts) => Math.max(0, Math.round((dayStart(Date.now()) - dayStart(ts)) / DAY));
  const clock = (ts) => {
    const d = new Date(ts);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  };

  function fmtDate(ts) {
    const d = new Date(ts);
    const year = d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() + '年' : '';
    return year + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  const fmtDateTime = (ts) => fmtDate(ts) + ' ' + clock(ts);

  function fmtShort(ts) {
    const n = daysAgo(ts);
    if (n === 0 && ts <= Date.now()) return clock(ts);
    if (n === 1) return '昨天';
    return fmtDate(ts);
  }

  function fmtAgo(ts) {
    const s = Math.max(0, Date.now() - ts) / 1000;
    if (s < 60) return '刚刚';
    if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
    if (s < 86400 * 30) return Math.floor(s / 86400) + ' 天前';
    return fmtDate(ts);
  }

  function toLocalInput(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + clock(ts);
  }

  const weekday = (ts) => '周' + '日一二三四五六'[new Date(ts).getDay()];
  /** 日程的完整时间：“12月15日 周二 14:00”。 */
  const fmtEvent = (ts) => fmtDate(ts) + ' ' + weekday(ts) + ' ' + clock(ts);

  /**
   * 一条记录的日程（面试、夏令营等）现在是什么情况；没有安排返回 null。
   * days：离那一天还有几天（负数是已经过去）；past：已经结束（开始两小时后算结束）。
   */
  function eventInfo(t) {
    if (!t.eventAt) return null;
    const now = Date.now();
    const days = Math.round((dayStart(t.eventAt) - dayStart(now)) / DAY);
    const past = t.eventAt + 2 * 3600000 < now;
    const label = t.eventLabel || '日程';
    let when;
    if (past) when = '已结束';
    else if (days <= 0) when = '今天 ' + clock(t.eventAt);
    else if (days === 1) when = '明天 ' + clock(t.eventAt);
    else when = '还有 ' + days + ' 天';
    return { label, days, past, when, tone: past ? '' : days <= 1 ? 'is-bad' : days <= 7 ? 'is-wait' : '', full: fmtEvent(t.eventAt) };
  }

  /** 列表卡片上的日程小标签：只显示还没结束的。 */
  function eventChip(t) {
    const ev = eventInfo(t);
    if (!ev || ev.past) return null;
    const day = ev.days <= 0 ? '今天' : ev.days === 1 ? '明天' : fmtDate(t.eventAt);
    const el = chip(clip(ev.label, 8) + ' · ' + day, ev.tone);
    el.title = ev.label + '：' + ev.full;
    return el;
  }

  /** 截止日期还剩多久的说法。 */
  function leftText(deadline) {
    const left = Abroad.daysLeft(deadline);
    if (left == null) return '';
    if (left < 0) return '已过 ' + -left + ' 天';
    if (left === 0) return '今天截止';
    return '还有 ' + left + ' 天';
  }

  /* ---------- 提示条 ---------- */

  // 用 popover 把提示条放进浏览器的“顶层”，这样弹窗打开时也不会被遮住
  const canPopover = typeof $toasts.showPopover === 'function';
  if (canPopover) $toasts.setAttribute('popover', 'manual');

  /** tone：'error' 红色、停留久一些；'note' 普通颜色、停留久一些；不传是普通提示。 */
  function toast(message, tone, action) {
    const el = h('div', { class: 'toast' + (tone === 'error' ? ' is-error' : '') + (action ? ' has-action' : '') }, h('span', null, message));
    if (action) {
      // 带一个按钮的提示（比如「撤销」）：点了就执行并马上收起
      el.append(
        h(
          'button',
          {
            class: 'toast-action',
            type: 'button',
            onclick: () => {
              el.remove();
              action.onclick();
            },
          },
          action.label
        )
      );
    }
    $toasts.append(el);
    if (canPopover) {
      try {
        const open = $toasts.matches(':popover-open');
        // 已经显示时，只有在弹窗盖住它的情况下才重新置顶
        if (open && document.querySelector('dialog[open]')) $toasts.hidePopover();
        if (!$toasts.matches(':popover-open')) $toasts.showPopover();
      } catch (_) { /* 忽略 */ }
    }
    setTimeout(() => {
      el.classList.add('is-leaving');
      setTimeout(() => {
        el.remove();
        if (canPopover && !$toasts.children.length) {
          try {
            $toasts.hidePopover();
          } catch (_) { /* 忽略 */ }
        }
      }, 260);
    }, action ? 8000 : tone ? 6500 : 3200); // 带「撤销」的多留一会儿
  }

  window.addEventListener('taoci:save-error', () => toast('保存失败：浏览器的本地存储空间不足或被禁用', 'error'));

  /* ---------- 弹窗 ---------- */

  function openDialog(title, build, wide) {
    const dlg = h('dialog', { class: 'dialog' + (wide ? ' is-wide' : '') });
    const close = () => {
      if (dlg.open) dlg.close();
    };
    dlg.append(h('div', { class: 'dialog-head' }, h('h2', null, title), iconBtn('close', '关闭', close)));
    append(dlg, build(close));

    // 点击遮罩关闭（按下和抬起都在遮罩上才算，避免拖选文字时误关）
    let downOnBackdrop = false;
    dlg.addEventListener('mousedown', (e) => {
      downOnBackdrop = e.target === dlg;
    });
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg && downOnBackdrop) close();
    });
    dlg._hid = ++dialogSeq;
    dlg.addEventListener('close', () => {
      dlg.remove();
      // 打开时往浏览历史里压了一条（见下）。从界面上关掉的，把那一条退掉；
      // 按返回键关的、或者已经被新页面换掉的（见 go），就不用管
      if (!dlg._byBack && history.state && history.state.taociDialog === dlg._hid) history.back();
    });

    document.body.append(dlg);
    dlg.showModal();
    // 手机上按返回键（或返回手势）应该先关掉弹窗，而不是离开当前页面：
    // 给弹窗在浏览历史里占一条，返回时回到的还是这个页面，只是弹窗没了
    history.pushState({ taociDialog: dlg._hid }, '');
    return dlg;
  }

  let dialogSeq = Date.now(); // 用时间起头：刷新页面后历史里残留的旧编号一定比新的小
  if (history.state && history.state.taociDialog) history.replaceState(null, '');

  window.addEventListener('popstate', () => {
    const cur = (history.state && history.state.taociDialog) || 0;
    const open = Array.from(document.querySelectorAll('dialog.dialog[open]'));
    // 回到的这一条如果属于一个已经不在的弹窗（比如两个弹窗一起关掉时留下的），再退一步
    if (cur && !open.some((d) => d._hid === cur)) {
      history.back();
      return;
    }
    open.reverse().forEach((d) => {
      if (d._hid > cur) {
        d._byBack = true;
        d.close();
      }
    });
  });

  function confirmDialog(o) {
    openDialog(o.title, (close) => [
      h('div', { class: 'dialog-body' }, h('p', { class: 'confirm-text' }, o.message)),
      h(
        'div',
        { class: 'dialog-foot' },
        h('button', { class: 'btn', type: 'button', autofocus: true, onclick: close }, '取消'),
        h(
          'button',
          {
            class: 'btn ' + (o.danger ? 'btn-danger' : 'btn-primary'),
            type: 'button',
            onclick: () => {
              close();
              o.onConfirm();
            },
          },
          o.confirmLabel || '确定'
        )
      ),
    ]);
  }

  function field(label, control, hint, optional) {
    return h(
      'label',
      { class: 'field' },
      h('span', { class: 'field-label' }, label, optional ? h('em', null, '选填') : null),
      control,
      hint ? h('span', { class: 'field-hint' }, hint) : null
    );
  }

  function copyText(text, doneMessage) {
    const done = () => toast(doneMessage || '已复制 ' + text);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => toast('复制失败，请手动选择复制', 'error'));
    } else {
      toast('当前环境不支持一键复制', 'error');
    }
  }

  /* ====================================================================
   * 路由
   * ==================================================================== */

  const hashFor = (mode, teacherId) => '#/' + (mode || '') + (teacherId ? '/' + encodeURIComponent(teacherId) : '');

  function go(mode, teacherId) {
    const next = hashFor(mode, teacherId);
    if (history.state && history.state.taociDialog) {
      // 弹窗还占着一条历史（刚点了「添加」「删除」之类）：直接把那一条换成新页面
      history.replaceState(null, '', next);
      onRoute();
    } else if (location.hash === next) onRoute();
    else location.hash = next;
  }

  let listBehind = false; // 正在看的记录是不是从列表点进来的（上一条历史就是列表）

  /** 窄屏详情页左上角的返回：从列表点进来的就真的“后退”，这样手机的返回键不会在列表和详情之间来回跳。 */
  function backToList() {
    if (listBehind) {
      history.back();
    } else {
      history.replaceState(null, '', hashFor(ui.mode));
      onRoute();
    }
  }

  function onRoute() {
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    const mode = Store.MODES[parts[0]] ? parts[0] : null;
    let teacherId = mode && parts[1] ? decodeURIComponent(parts[1]) : null;
    listBehind = !!teacherId && ui.mode === mode && !ui.teacherId;
    if (teacherId) {
      const t = Store.teacher(teacherId);
      if (!t || t.mode !== mode) {
        teacherId = null;
        history.replaceState(null, '', hashFor(mode));
      }
    }
    const modeChanged = mode !== ui.mode;
    ui.mode = mode;
    ui.teacherId = teacherId;
    if (modeChanged) {
      ui.search = '';
      ui.filter = 'all';
    }
    render(modeChanged);
    if (teacherId) Store.markSeen(teacherId);
  }

  function render(rebuild) {
    if (!ui.mode) {
      shell = null;
      shownTeacherId = null;
      renderLanding();
      return;
    }
    landingShown = false;
    // 正在查看的记录被删除（比如在另一个标签页里）时退回列表
    if (ui.teacherId && !Store.teacher(ui.teacherId)) {
      ui.teacherId = null;
      history.replaceState(null, '', hashFor(ui.mode));
    }
    if (!shell || rebuild) buildShell();
    updateSidebar();
    updateDetail();
  }

  /* ====================================================================
   * 首页：选择保研套磁 / 博士套磁 / 海外申请
   * ==================================================================== */

  /**
   * 首页卡片上的一行小结和进度：
   *   套磁看“有多少位老师回复了”，海外申请看“投了多少份”。
   */
  function modeSummary(key) {
    const list = Store.teachers(key);
    if (!list.length) return { text: '还没有记录', ratio: null };
    const parts = [];
    let done = 0;
    if (kindOf(key) === 'apply') {
      let offers = 0;
      list.forEach((t) => {
        if (statusFor(t).key !== 'todo') done++;
        if (t.result === 'offer') offers++;
      });
      parts.push(list.length + ' 份申请');
      if (done) parts.push('已投递 ' + done);
      if (offers) parts.push('录取 ' + offers);
    } else {
      let follow = 0;
      list.forEach((t) => {
        const st = Store.stats(t.id);
        if (st.teacher) done++;
        if (statusOf(st, t).key === 'follow') follow++;
      });
      parts.push(list.length + ' 位老师');
      if (done) parts.push('已回复 ' + done);
      if (follow) parts.push('该跟进 ' + follow);
    }
    return { text: parts.join(' · '), ratio: done / list.length, title: (kindOf(key) === 'apply' ? '已投递 ' : '已回复 ') + done + ' / ' + list.length };
  }

  let landingShown = false; // 首页已经在屏幕上时，数据变化只重画，不再播放进场动画

  function renderLanding() {
    document.title = '套磁助手';
    const cards = Object.keys(Store.MODES).map((key) => {
      const m = Store.MODES[key];
      const sum = modeSummary(key);
      return h(
        'a',
        { class: 'mode-card', href: hashFor(key) },
        h('span', { class: 'mode-tag' }, m.tag),
        h('span', { class: 'mode-title' }, m.label),
        h('span', { class: 'mode-desc' }, m.desc),
        sum.ratio == null ? null : h('span', { class: 'mode-bar', title: sum.title }, h('i', { style: 'width:' + Math.round(sum.ratio * 100) + '%' })),
        h('span', { class: 'mode-foot' }, h('span', null, sum.text), h('span', { class: 'mode-go' }, '进入', icon('arrow')))
      );
    });

    const entering = !landingShown;
    landingShown = true;
    $app.replaceChildren(
      h(
        'main',
        { class: 'landing' },
        h(
          'div',
          { class: 'landing-inner' + (entering ? ' is-entering' : '') },
          h('div', { class: 'landing-brand' }, h('span', { class: 'brand-mark' }, icon('mail')), '套磁助手'),
          h('h1', null, '你这次要准备哪一种申请？'),
          h(
            'p',
            { class: 'landing-sub' },
            '套磁，就是在申请前主动给多位导师发邮件建立联系，看看谁的研究方向和你最契合。申请海外院校，则要同时盯着一串学校的排名、网申和结果。这里帮你把每一位老师、每一所学校、每一封往来邮件都理清楚。'
          ),
          h('div', { class: 'mode-grid' }, cards),
          todoSection(),
          h('p', { class: 'landing-note' }, '所有数据只保存在你自己的浏览器里；接入 Gmail 时只申请只读权限。'),
          installEvent ? h('p', { class: 'landing-note is-action' }, '可以', linkBtn('安装成应用', installApp), '：从桌面图标直接打开，没有网络也能用。') : null,
          Store.allTeachers().length ? null : h('p', { class: 'landing-note is-action' }, '第一次来？', linkBtn('载入示例数据', loadSample), '，看看用起来是什么样子。'),
          Store.sampleCount() ? h('p', { class: 'landing-note is-action' }, '现在看到的记录里有示例数据。', linkBtn('清除示例数据', askClearSample)) : null
        )
      )
    );
  }

  /**
   * 首页的“接下来要做的事”：可能有结果的邮件、新回复、快截止还没投的申请、该跟进的老师。
   * 越紧急越靠前（rank 越小）。
   */
  function todoItems() {
    const items = [];
    Store.allTeachers().forEach((t) => {
      const href = hashFor(t.mode, t.id);
      const emails = Store.emails(t.id);
      const isApply = kindOf(t.mode) === 'apply';

      // 日程：一周内的排在最前面；刚结束三天内的提醒一下后续
      const ev = eventInfo(t);
      if (ev) {
        const whom = isApply ? t.school : t.school + ' ' + t.name;
        if (!ev.past && ev.days <= 7) {
          items.push({ rank: 0.5 + Math.max(ev.days, 0) / 100, href, tone: ev.tone, tag: ev.days <= 0 ? '今天' : ev.days === 1 ? '明天' : ev.days + ' 天后', text: whom + ' · ' + ev.label + '，' + ev.full });
        } else if (ev.past && ev.days >= -3) {
          items.push({ rank: 3.5, href, tone: '', tag: '已结束', text: whom + ' 的' + ev.label + '结束了，' + (isApply ? '有消息后记得更新录取结果' : '可以发一封感谢信，再更新进展') });
        }
      }

      if (isApply) {
        if (Abroad.hint(t, emails)) items.push({ rank: 0, href, tone: 'is-good', tag: '新进展', text: t.school + '：收到一封可能和结果有关的邮件' });
        else if (t.unseen) items.push({ rank: 1, href, tone: 'is-good', tag: '新邮件', text: t.school + ' 发来 ' + t.unseen + ' 封新邮件' });

        const left = Abroad.daysLeft(t.deadline);
        if (left != null && left <= 14 && left >= -30 && applyStatus(t, Abroad.submission(t, emails)).key === 'todo') {
          const mat = Abroad.progress(t);
          items.push({
            rank: 2 + Math.max(left, -1) / 100,
            href,
            tone: left <= 3 ? 'is-bad' : 'is-wait',
            tag: left < 0 ? '已截止' : left === 0 ? '今天截止' : '剩 ' + left + ' 天',
            text: t.school + ' · ' + t.name + ' 还没有投递' + (mat.total && mat.done < mat.total ? '，材料 ' + mat.done + '/' + mat.total : ''),
          });
        }
        return;
      }

      const who = t.school + ' ' + t.name;
      if (t.unseen) items.push({ rank: 1, href, tone: 'is-good', tag: '新回复', text: who + ' 回复了你' });
      const status = statusOf(Store.stats(t.id), t);
      if (status.key === 'follow') items.push({ rank: 4 - Math.min(status.days, 99) / 100, href, tone: 'is-wait', tag: '该跟进', text: who + ' 已经 ' + status.days + ' 天没有回复' });
    });

    const backup = backupDue();
    if (backup) items.push({ rank: 9, onclick: exportBackup, icon: 'download', tone: '', tag: '备份', text: backup });
    return items.sort((a, b) => a.rank - b.rank);
  }

  /**
   * 该不该提醒备份。数据只存在这个浏览器里，清一次浏览数据就没了，所以隔一段时间提醒导出一份。
   * 自己的记录不到 3 条时不打扰；从没备份过的，等最早那条记录满一周再提醒。返回提醒的文字，不需要提醒返回空。
   */
  function backupDue() {
    const own = Store.allTeachers().filter((t) => !t.sample);
    if (own.length < 3) return '';
    const last = Store.settings().lastBackupAt;
    const tail = '数据只存在这个浏览器里，点这里导出一份';
    if (last) return Date.now() - last > 30 * DAY ? '上次备份是 ' + daysAgo(last) + ' 天前。' + tail : '';
    const oldest = Math.min.apply(null, own.map((t) => t.createdAt));
    return Date.now() - oldest > 7 * DAY ? '还没有备份过。' + tail : '';
  }

  function todoSection() {
    const items = todoItems();
    if (!items.length) return null;
    const shown = items.slice(0, 6);
    const row = (it) => {
      const kids = [chip(it.tag, it.tone), h('span', { class: 'todo-text ellipsis' }, it.text), icon(it.icon || 'arrow')];
      return it.onclick ? h('button', { class: 'todo-item', type: 'button', onclick: it.onclick }, kids) : h('a', { class: 'todo-item', href: it.href }, kids);
    };
    return h(
      'section',
      { class: 'todo' },
      h('h2', null, '接下来要做的事'),
      h('div', { class: 'todo-list' }, shown.map(row)),
      items.length > shown.length ? h('p', { class: 'todo-more' }, '还有 ' + (items.length - shown.length) + ' 项，进入各个列表可以看到。') : null
    );
  }

  /* ====================================================================
   * 工作区骨架
   * ==================================================================== */

  function buildShell() {
    // 从首页进来（或刚打开页面）时播放进场动画；在三种类型之间切换时不播，免得闪
    const entering = !shell;
    shell = {};
    shownTeacherId = null;
    const w = wordsFor(ui.mode);
    const isApply = kindOf(ui.mode) === 'apply';

    shell.syncLabel = h('span', null, '更新邮件');
    shell.syncBtn = h('button', { class: 'btn btn-sm', type: 'button', title: '从 Gmail 更新所有老师和申请的邮件', onclick: syncAll }, icon('refresh'), shell.syncLabel);

    const searchInput = h('input', {
      type: 'search',
      placeholder: w.search,
      'aria-label': w.searchLabel,
      title: '按 / 键可以直接开始搜索',
      oninput: (e) => {
        ui.search = e.target.value.trim().toLowerCase();
        updateSidebar();
      },
    });
    shell.search = searchInput;

    shell.sortLabel = h('span');
    const sortBtn = h(
      'button',
      {
        class: 'sort-btn',
        type: 'button',
        title: '切换排序方式',
        onclick: () => {
          const s = Store.settings();
          if (isApply) {
            const order = Store.APPLY_SORTS;
            Store.setSettings({ applySort: order[(order.indexOf(s.applySort) + 1) % order.length] });
          } else {
            Store.setSettings({ teacherSort: s.teacherSort === 'recent' ? 'created' : 'recent' });
          }
        },
      },
      icon('sort'),
      shell.sortLabel
    );

    shell.filters = h('div', { class: 'filter-row', role: 'group', 'aria-label': '按状态筛选', hidden: true });
    shell.list = h('div', { class: 'teacher-list' });
    shell.foot = h('div', { class: 'side-foot' });
    shell.detail = h('main', { class: 'detail' });

    const seg = h(
      'nav',
      { class: 'seg', 'aria-label': '切换申请类型' },
      Object.keys(Store.MODES).map((key) =>
        h('a', { href: hashFor(key), class: key === ui.mode ? 'is-on' : '', 'aria-current': key === ui.mode ? 'page' : null }, Store.MODES[key].label)
      )
    );

    const sidebar = h(
      'aside',
      { class: 'sidebar' },
      h(
        'div',
        { class: 'side-head' },
        h(
          'div',
          { class: 'side-top' },
          h('a', { class: 'brand', href: '#/', title: '返回首页' }, h('span', { class: 'brand-mark' }, icon('mail')), '套磁助手'),
          h(
            'div',
            { class: 'side-tools' },
            shell.syncBtn,
            iconBtn('calendar', isApply ? '把还没投递的申请的截止日期和还没到的日程导出到日历' : '把还没到的面试等日程导出到日历', () => exportCalendar(null)),
            iconBtn('sliders', '设置', () => openSettings(false))
          )
        ),
        seg,
        // 文字包在 span 里：手机上这个按钮会变成右下角只有加号的圆形按钮
        h('button', { class: 'btn btn-primary btn-block add-btn', type: 'button', title: '快捷键：N', 'aria-label': w.add, onclick: () => openForm(null) }, icon('plus'), h('span', null, w.add)),
        h(
          'div',
          { class: 'search-row' },
          h('div', { class: 'search' }, icon('search'), searchInput, h('kbd', { 'aria-hidden': 'true' }, '/')),
          sortBtn
        ),
        shell.filters
      ),
      shell.list,
      shell.foot
    );

    shell.root = h('div', { class: 'workspace' + (entering ? ' is-entering' : '') }, sidebar, shell.detail);
    $app.replaceChildren(shell.root);
  }

  /** 添加 / 修改：按记录类型打开对应的表单。 */
  function openForm(existing) {
    const mode = existing ? existing.mode : ui.mode;
    if (kindOf(mode) === 'apply') openApplyForm(existing);
    else openTeacherForm(existing);
  }

  /* ====================================================================
   * 左侧：列表
   * ==================================================================== */

  /**
   * 和一位老师的邮件往来到哪一步了。key 用来筛选：
   *   none 未联系 / other 只有第三方的邮件 / replied 老师已回复 / waiting 等待回复 / follow 该跟进了
   * 发信后超过设置的天数还没回复就提醒跟进；老师已经给了明确答复（确定接收 / 没有名额）就不再提醒。
   */
  function statusOf(stats, t) {
    if (!stats.total) return { key: 'none', text: '未联系', tone: '' };
    if (!stats.lastTalk) return { key: 'other', text: '有邮件往来', tone: '' };
    if (stats.lastTalk.dir === 'teacher') return { key: 'replied', text: '老师已回复', tone: 'is-good' };
    const n = daysAgo(stats.lastTalk.date);
    const limit = Store.settings().followUpDays;
    const settled = !!t && (t.stage === 'accepted' || t.stage === 'declined');
    if (limit && n >= limit && !settled) return { key: 'follow', text: '该跟进了 · ' + n + ' 天', tone: 'is-bad', days: n };
    return { key: 'waiting', text: n ? '等待回复 · ' + n + ' 天' : '今天已发信', tone: 'is-wait', days: n };
  }

  /**
   * 一份海外申请现在到哪一步了：有结果看结果，没结果看投没投。
   * key 用来筛选：todo 未投递 / submitted 已投递 / decided 有结果。
   */
  function applyStatus(t, sub) {
    if (t.result !== 'pending') {
      const r = Abroad.resultOf(t.result);
      return { key: 'decided', text: r.label, tone: r.tone };
    }
    if (sub.state === 'confirmed') return { key: 'submitted', text: '已确认投递', tone: 'is-good' };
    if (sub.state === 'marked') return { key: 'submitted', text: '已投递 · 待确认', tone: 'is-wait' };
    const left = Abroad.daysLeft(t.deadline);
    if (left == null || left > 14) return { key: 'todo', text: '未投递', tone: '' };
    if (left < 0) return { key: 'todo', text: '未投递 · 已截止', tone: 'is-bad' };
    if (left === 0) return { key: 'todo', text: '未投递 · 今天截止', tone: 'is-bad' };
    return { key: 'todo', text: '未投递 · 剩 ' + left + ' 天', tone: 'is-wait' };
  }

  /** 一条记录现在的状态（两种记录通用）。 */
  const statusFor = (t, stats) => (kindOf(t.mode) === 'apply' ? applyStatus(t, Abroad.submission(t, Store.emails(t.id))) : statusOf(stats || Store.stats(t.id), t));

  function cardActions(t) {
    return h(
      'div',
      { class: 'tcard-actions' },
      iconBtn('edit', '修改', () => openForm(t)),
      iconBtn('trash', '删除', () => askDelete(t), 'is-danger'),
      starBtn(t.starred, '取消重点标记', '标为重点', () => Store.toggleTeacherStar(t.id))
    );
  }

  function teacherCard(t, stats, status) {
    const stage = t.stage ? stageOf(t.stage) : null;
    return h(
      'div',
      { class: 'tcard' + (t.id === ui.teacherId ? ' is-active' : '') },
      h(
        'a',
        { class: 'tcard-main', href: hashFor(t.mode, t.id), 'aria-current': t.id === ui.teacherId ? 'page' : null },
        h('div', { class: 'tcard-school ellipsis' }, t.school),
        h('div', { class: 'tcard-name' }, h('span', { class: 'ellipsis' }, t.name), sampleTag(t), t.unseen ? h('span', { class: 'dot', title: '有 ' + t.unseen + ' 封新回复' }) : null),
        h('div', { class: 'tcard-research ellipsis' + (t.research ? '' : ' is-blank') }, t.research || '研究方向未填写'),
        h('div', { class: 'tcard-note' + (t.note ? '' : ' is-blank') }, t.note || '暂无备注'),
        h(
          'div',
          { class: 'tcard-foot' },
          h('span', { class: 'chips' }, chip(status.text, status.tone), stage ? chip(stage.label, stage.tone) : null, eventChip(t)),
          stats.last ? h('span', null, fmtShort(stats.last.date)) : null
        )
      ),
      cardActions(t)
    );
  }

  /** 海外申请的卡片：国家和排名 / 学校 / 项目 / 备注。还没投递的显示材料进度和截止日期。 */
  function applyCard(t, stats, status) {
    const waiting = status.key === 'todo';
    const mat = Abroad.progress(t);
    const when = waiting && t.deadline ? '截止 ' + fmtDate(Abroad.deadlineTime(t.deadline)) : stats.last ? fmtShort(stats.last.date) : '';
    const side = [waiting && mat.total ? '材料 ' + mat.done + '/' + mat.total : '', when].filter(Boolean).join(' · ');
    return h(
      'div',
      { class: 'tcard' + (t.id === ui.teacherId ? ' is-active' : '') },
      h(
        'a',
        { class: 'tcard-main', href: hashFor(t.mode, t.id), 'aria-current': t.id === ui.teacherId ? 'page' : null },
        h('div', { class: 'tcard-school ellipsis' }, [t.country, Abroad.rankLine(t)].filter(Boolean).join(' · ')),
        h('div', { class: 'tcard-name' }, h('span', { class: 'ellipsis' }, t.school), tierTag(t), sampleTag(t), t.unseen ? h('span', { class: 'dot', title: '有 ' + t.unseen + ' 封学校的新邮件' }) : null),
        h('div', { class: 'tcard-research ellipsis' }, t.name),
        h('div', { class: 'tcard-note' + (t.note ? '' : ' is-blank') }, t.note || '暂无备注'),
        h('div', { class: 'tcard-foot' }, h('span', { class: 'chips' }, chip(status.text, status.tone), eventChip(t)), side ? h('span', null, side) : null)
      ),
      cardActions(t)
    );
  }

  function updateSidebar() {
    const isApply = kindOf(ui.mode) === 'apply';
    const w = wordsFor(ui.mode);
    const all = Store.teachers(ui.mode);
    const stats = new Map(all.map((t) => [t.id, Store.stats(t.id)]));
    const status = new Map(all.map((t) => [t.id, statusFor(t, stats.get(t.id))]));
    const sort = isApply ? Store.settings().applySort : Store.settings().teacherSort;
    const q = ui.search;

    /* 状态筛选：只列出有记录的状态；记录太少或只有一种状态时不显示 */
    const counts = {};
    all.forEach((t) => {
      const key = status.get(t.id).key;
      counts[key] = (counts[key] || 0) + 1;
    });
    const filters = FILTERS[kindOf(ui.mode)].filter((f) => f.key === 'all' || counts[f.key] || f.key === ui.filter);
    const filterHadFocus = shell.filters.contains(document.activeElement);
    shell.filters.hidden = ui.filter === 'all' && (all.length < 2 || filters.length < 3);
    shell.filters.replaceChildren(
      ...filters.map((f) =>
        h(
          'button',
          {
            class: 'filter' + (f.key === ui.filter ? ' is-on' : ''),
            type: 'button',
            'aria-pressed': f.key === ui.filter ? 'true' : 'false',
            onclick: () => {
              ui.filter = f.key;
              updateSidebar();
            },
          },
          f.label,
          f.key === 'all' ? null : h('span', null, counts[f.key] || 0)
        )
      )
    );
    if (filterHadFocus) {
      const on = shell.filters.querySelector('.is-on');
      if (on) on.focus();
    }

    const haystack = (t) => {
      const uni = isApply ? Abroad.byId(t.uniId) : null;
      return [t.school, t.name, t.research, t.note, t.email, t.country, t.tier ? tierOf(t.tier).label : '', uni ? uni.en + ' ' + uni.alias : ''].join('\n').toLowerCase();
    };
    const list = all.filter((t) => (ui.filter === 'all' || status.get(t.id).key === ui.filter) && (!q || haystack(t).includes(q)));

    // “最近联系”：按最后一封邮件的时间，还没有邮件的按添加时间
    const activity = (t) => (stats.get(t.id).last ? stats.get(t.id).last.date : t.createdAt);
    const byCreated = (a, b) => a.createdAt - b.createdAt;
    const sorters = {
      recent: (a, b) => activity(b) - activity(a),
      created: byCreated,
      // 没填截止日期 / 没有排名的排在最后
      deadline: (a, b) => (Abroad.deadlineTime(a.deadline) || 9e15) - (Abroad.deadlineTime(b.deadline) || 9e15) || byCreated(a, b),
      qs: (a, b) => Math.min(Abroad.rankNum(a.qs), 9e15) - Math.min(Abroad.rankNum(b.qs), 9e15) || byCreated(a, b),
    };
    list.sort(sorters[sort] || sorters.recent);

    const card = isApply ? applyCard : teacherCard;
    const starred = list.filter((t) => t.starred);
    const rest = list.filter((t) => !t.starred);
    const kids = [];

    if (!all.length) {
      kids.push(h('div', { class: 'list-empty' }, h('strong', null, w.none), w.noneHint));
    } else if (!list.length) {
      kids.push(h('div', { class: 'list-empty' }, w.noMatch));
    } else {
      if (starred.length) {
        kids.push(h('div', { class: 'list-label' }, icon('star'), w.starred));
        starred.forEach((t) => kids.push(card(t, stats.get(t.id), status.get(t.id))));
      }
      if (rest.length) {
        kids.push(h('div', { class: 'list-label' }, starred.length ? w.rest : (ui.filter === 'all' ? w.all : '筛选结果') + '（' + rest.length + '）'));
        rest.forEach((t) => kids.push(card(t, stats.get(t.id), status.get(t.id))));
      }
    }
    if (all.some((t) => t.sample)) {
      kids.unshift(h('div', { class: 'list-note' }, '带「示例」标记的是示例数据。', linkBtn('清除示例', askClearSample)));
    }

    shell.list.replaceChildren(...kids);
    shell.sortLabel.textContent = { recent: w.recent, created: '添加顺序', deadline: '截止日期', qs: 'QS 排名' }[sort] || w.recent;
    updateSyncUI();
  }

  /* ====================================================================
   * 邮件翻译
   * ==================================================================== */

  const trans = new Map(); // 邮件 id → 翻译面板的状态
  const bodies = new Map(); // 邮件 id → 正文。只放在内存里，不写入本地存储

  async function loadBody(id) {
    if (bodies.has(id)) return bodies.get(id);
    if (!Gmail.hasToken()) {
      const clientId = getClientId();
      if (!clientId) throw new Error('还没有接入 Gmail');
      await Gmail.ensureToken(clientId, Store.settings().gmailAddress);
    }
    const text = await Gmail.fetchBody(id);
    if (bodies.size > 200) bodies.clear();
    bodies.set(id, text);
    return text;
  }

  function toggleTranslate(e) {
    const st = trans.get(e.id);
    const to = Store.settings().translateTo;
    if (st && st.open) {
      st.open = false;
      paintTrans(e.id);
      return;
    }
    // 已经有结果、目标语言也没变：直接再展开
    if (st && st.to === to && (st.status === 'done' || st.status === 'same' || st.status === 'fallback')) {
      st.open = true;
      paintTrans(e.id);
      return;
    }
    runTranslate(e);
  }

  async function runTranslate(e) {
    const to = Store.settings().translateTo;
    const st = { id: e.id, open: true, status: 'loading', step: '正在准备…', to, from: '', units: [], seps: [], out: [], notes: [], hasSubject: false, showOriginal: false, reason: '', error: '', retry: () => runTranslate(e) };
    trans.set(e.id, st);
    paintTrans(e.id);

    const alive = () => trans.get(e.id) === st && st.open;
    const step = (text) => {
      st.step = text;
      if (alive() && st.status === 'loading') paintTrans(e.id);
    };
    const onDownload = (p) => step('正在下载翻译模型 ' + Math.round(p * 100) + '%（每种语言只需下载一次）');

    // 浏览器下载语言模型要求“使用者刚刚点击过”，所以先按标题和摘要猜出语言，马上开始准备
    const early = Translate.guess([e.subject, e.snippet].filter(Boolean).join('\n'));
    if (early && !Translate.same(early, to)) Translate.translator(early, to, onDownload).catch(() => {});

    let body = '';
    if (e.source === 'gmail') {
      step('正在读取邮件正文…');
      try {
        body = await loadBody(e.id);
      } catch (err) {
        st.notes.push('没能读取正文（' + ((err && err.message) || '未知错误') + '），只处理了标题和摘要');
      }
      if (!alive()) return;
    }

    let cut = false;
    if (body.trim()) {
      const stripped = Translate.stripQuoted(body);
      body = stripped.text;
      cut = stripped.cut;
    }
    const prepared = Translate.prepare(body.trim() ? body : e.snippet || '');
    st.hasSubject = !!e.subject;
    st.units = (e.subject ? [e.subject] : []).concat(prepared.units);
    st.seps = (e.subject ? ['\n\n'] : []).concat(prepared.seps);
    if (cut) st.notes.push('已省略引用的历史邮件');
    if (prepared.truncated) st.notes.push('邮件较长，只处理了前 ' + Translate.MAX_CHARS + ' 个字符');
    if (e.source !== 'gmail') st.notes.push(e.source === 'sample' ? '示例邮件只有标题和摘要' : '手动记录只有标题');

    if (!st.units.length) {
      st.status = 'error';
      st.error = '这封邮件没有可以翻译的文字。';
      st.retry = null;
      paintTrans(e.id);
      return;
    }

    step('正在识别语言…');
    st.from = await Translate.detect(Translate.join(st.units, st.seps));
    if (!alive()) return;
    if (Translate.same(st.from, to)) {
      st.status = 'same';
      paintTrans(e.id);
      return;
    }
    if (!st.from) st.from = 'en';

    step('正在翻译…');
    try {
      const out = await Translate.translate(st.units, st.from, to, {
        onDownload,
        alive,
        onUnit: (done) => {
          st.out = done;
          st.status = 'partial';
          if (alive()) paintTrans(e.id);
        },
      });
      if (!alive()) return;
      st.out = out;
      st.status = 'done';
    } catch (err) {
      const kind = err && err.kind;
      if (kind === 'gesture') st.status = 'gesture';
      else if (kind === 'unsupported' || kind === 'unavailable') {
        st.status = 'fallback';
        st.reason = kind;
      } else {
        st.status = 'error';
        st.error = kind === 'timeout' ? '翻译模型准备超时了，请稍后再试。' : '翻译失败：' + ((err && err.message) || '未知错误');
      }
    }
    if (trans.get(e.id) === st) paintTrans(e.id);
  }

  /** 标题加粗，正文保持原来的分段。 */
  function transText(units, seps, hasSubject) {
    if (!units.length) return null;
    if (!hasSubject) return Translate.join(units, seps);
    return [h('strong', null, units[0]), units.length > 1 ? '\n\n' + Translate.join(units.slice(1), seps.slice(1)) : null];
  }

  function transPanel(st) {
    const box = h('div', { class: 'trans' });
    const original = () => Translate.join(st.units, st.seps);
    const repaint = () => paintTrans(st.id);
    const notes = st.notes.length ? h('div', { class: 'trans-notes' }, st.notes.join(' · ')) : null;
    const originalBlock = () => h('div', { class: 'trans-text is-original' }, transText(st.units, st.seps, st.hasSubject));
    const googleLink = (label, primary) =>
      h(
        'a',
        {
          class: 'btn btn-sm' + (primary ? ' btn-primary' : ''),
          href: Translate.googleUrl(original(), st.to),
          target: '_blank',
          rel: 'noopener noreferrer',
          title: '在新标签页打开 Google 翻译；这封邮件的文字会发送给 Google 翻译',
        },
        label,
        icon('external')
      );

    if (st.status === 'loading') {
      box.append(h('div', { class: 'trans-status is-spinning' }, icon('refresh'), st.step));
      return box;
    }

    if (st.status === 'error') {
      append(box, [h('div', { class: 'trans-status is-error' }, st.error), st.retry ? h('div', { class: 'trans-actions' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: st.retry }, '重试')) : null]);
      return box;
    }

    if (st.status === 'gesture') {
      box.append(
        h('div', { class: 'trans-status' }, '第一次翻译这种语言，浏览器需要先下载语言模型（只需一次，之后离线也能用）。'),
        h('div', { class: 'trans-actions' }, h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: st.retry }, '下载并翻译'), googleLink('改用 Google 翻译'))
      );
      return box;
    }

    if (st.status === 'same') {
      append(box, [h('div', { class: 'trans-meta' }, '这封邮件已经是' + Translate.langName(st.from) + '，不需要翻译。下面是原文。'), originalBlock(), notes]);
      return box;
    }

    if (st.status === 'fallback') {
      append(box, [
        h(
          'div',
          { class: 'trans-meta' },
          st.reason === 'unavailable'
            ? '浏览器的内置翻译暂时不支持「' + Translate.langName(st.from) + ' → ' + Translate.targetLabel(st.to) + '」。下面是原文，可以交给 Google 翻译。'
            : '这个浏览器没有内置翻译（需要电脑版 Chrome 138 或更高版本）。下面是原文，可以交给 Google 翻译。'
        ),
        originalBlock(),
        notes,
        h('div', { class: 'trans-actions' }, googleLink('在 Google 翻译中打开', true), h('button', { class: 'btn btn-sm', type: 'button', onclick: () => copyText(original(), '已复制原文') }, '复制原文')),
      ]);
      return box;
    }

    // partial / done
    const progress = st.status === 'partial' ? ' · 正在翻译 ' + st.out.length + '/' + st.units.length : '';
    append(box, [
      h('div', { class: 'trans-meta' }, Translate.langName(st.from) + ' → ' + Translate.targetLabel(st.to) + ' · 由浏览器在本机翻译' + progress),
      h('div', { class: 'trans-text' }, transText(st.out, st.seps, st.hasSubject)),
      notes,
    ]);
    if (st.status === 'done') {
      box.append(
        h(
          'div',
          { class: 'trans-actions' },
          h(
            'button',
            {
              class: 'btn btn-sm',
              type: 'button',
              onclick: () => {
                st.showOriginal = !st.showOriginal;
                repaint();
              },
            },
            st.showOriginal ? '隐藏原文' : '对照原文'
          ),
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => copyText(Translate.join(st.out, st.seps), '已复制译文') }, '复制译文'),
          googleLink('Google 翻译')
        )
      );
      if (st.showOriginal) box.append(originalBlock());
    }
    return box;
  }

  /** 只重画某一封邮件的翻译面板，不动整个详情页（逐段出译文时不会闪）。 */
  function paintTrans(id) {
    if (!shell) return;
    const row = shell.detail.querySelector('[data-mail="' + CSS.escape(id) + '"]');
    if (!row) return;
    const st = trans.get(id);
    const open = !!(st && st.open);
    const old = row.querySelector(':scope > .trans');
    const next = open ? transPanel(st) : null;
    if (old && next) old.replaceWith(next);
    else if (old) old.remove();
    else if (next) row.append(next);
    const btn = row.querySelector('.txt-btn');
    if (btn) {
      btn.classList.toggle('is-on', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.title = open ? '收起译文' : '翻译这封邮件';
    }
  }

  /* ====================================================================
   * 右侧：邮件往来（老师和申请共用）
   * ==================================================================== */

  const mailHref = (e) => (e.source === 'gmail' ? Gmail.link(e, Store.settings().gmailAddress) : e.link || null);

  function mailRow(t, e) {
    const w = wordsFor(t.mode);
    const href = mailHref(e);
    const who = e.dir === 'teacher' ? w.who : e.dir === 'me' ? '我' : '其他';
    const whoTitle = e.dir === 'teacher' ? w.whoTitle : e.dir === 'me' ? '我发出的邮件' : '发件人：' + (e.fromName || e.fromAddr || '未知');
    const st = trans.get(e.id);
    const open = !!(st && st.open);

    const main = h(
      href ? 'a' : 'div',
      {
        class: 'mail-main',
        href,
        target: href ? '_blank' : null,
        rel: href ? 'noopener noreferrer' : null,
        title: href ? (e.source === 'gmail' ? '在 Gmail 中打开这封邮件' : '打开链接') : null,
      },
      h('span', { class: 'who who-' + e.dir, title: whoTitle }, who),
      h(
        'span',
        { class: 'mail-text' },
        h('span', { class: 'mail-subject' }, h('span', { class: 'ellipsis' }, e.subject || '（无主题）'), href ? icon('external') : null),
        e.snippet ? h('span', { class: 'mail-snippet ellipsis' }, e.snippet) : null
      ),
      h(
        'span',
        { class: 'mail-side' },
        h('time', null, fmtDateTime(e.date)),
        e.spam ? h('span', { class: 'tag is-warn', title: '这封邮件在 Gmail 的垃圾邮件箱里' }, '在垃圾箱') : null,
        e.source === 'manual' ? h('span', { class: 'tag' }, '手动记录') : e.source === 'sample' ? h('span', { class: 'tag' }, '示例') : null
      )
    );

    const translateBtn = h(
      'button',
      {
        class: 'icon-btn txt-btn' + (open ? ' is-on' : ''),
        type: 'button',
        title: open ? '收起译文' : '翻译这封邮件',
        'aria-label': '翻译这封邮件',
        'aria-expanded': open ? 'true' : 'false',
        onclick: () => toggleTranslate(e),
      },
      '译'
    );

    return h(
      'div',
      { class: 'mail-row dir-' + e.dir + (e.starred ? ' is-starred' : ''), 'data-mail': e.id },
      h(
        'div',
        { class: 'mail-line' },
        main,
        h(
          'div',
          { class: 'mail-tools' },
          e.source === 'manual' ? iconBtn('trash', '删除这条记录', () => Store.deleteEmail(t.id, e.id), 'is-danger') : null,
          translateBtn,
          starBtn(e.starred, '取消重点标记', '标为重点', () => Store.toggleEmailStar(t.id, e.id))
        )
      ),
      open ? transPanel(st) : null
    );
  }

  /** 工具栏 + 邮件列表。emails 已经按使用者选的顺序排好。 */
  function mailBlock(t, emails, desc) {
    const isApply = kindOf(t.mode) === 'apply';
    const w = wordsFor(t.mode);
    const starred = emails.filter((e) => e.starred);
    const rest = emails.filter((e) => !e.starred);
    const fromThem = emails.filter((e) => e.dir === 'teacher').length;
    const fromMe = emails.filter((e) => e.dir === 'me').length;
    const out = [];

    out.push(
      h(
        'div',
        { class: 'toolbar' },
        h('div', { class: 'toolbar-title' }, h('h2', null, '邮件往来'), h('span', null, emails.length ? '共 ' + emails.length + ' 封 · ' + w.who + ' ' + fromThem + ' · 我 ' + fromMe : '暂无记录')),
        h(
          'div',
          { class: 'toolbar-actions' },
          h(
            'button',
            { class: 'btn btn-sm', type: 'button', title: '切换时间顺序', onclick: () => Store.setSettings({ emailSort: desc ? 'asc' : 'desc' }) },
            icon('sort'),
            desc ? '从晚到早' : '从早到晚'
          ),
          isApply ? null : h('button', { class: 'btn btn-sm', type: 'button', title: '首次联系、跟进、感谢回复的邮件模板', onclick: () => openTemplates(t, null) }, icon('mail'), '邮件模板'),
          h('button', { class: 'btn btn-sm', type: 'button', title: '不用 Gmail 时，可以手动记一条', onclick: () => openManualForm(t) }, icon('plus'), '手动记录')
        )
      )
    );

    if (!emails.length) {
      const connected = !!getClientId();
      out.push(
        h(
          'div',
          { class: 'mail-empty' },
          h('strong', null, '还没有邮件记录'),
          isApply
            ? connected
              ? '提交网申后点上面的「检查投递」，会从 Gmail 找出这所学校发来的确认信和通知。'
              : '接入 Gmail 后，可以自动找出这所学校发来的确认信和通知；也可以先手动记录。'
            : connected
              ? '点击左上角的「更新邮件」，从 Gmail 同步你和这位老师的往来邮件。'
              : '接入 Gmail 后点一下「更新邮件」即可自动同步；也可以先手动记录。',
          connected ? null : h('div', null, h('button', { class: 'btn btn-sm', type: 'button', style: 'margin-top:14px', onclick: () => openSettings(false) }, '接入 Gmail'))
        )
      );
      return out;
    }

    if (starred.length) {
      out.push(h('section', { class: 'mail-section' }, h('div', { class: 'section-title is-star' }, icon('star'), '重点标记'), h('div', { class: 'mail-list' }, starred.map((e) => mailRow(t, e)))));
    }
    if (rest.length) {
      out.push(
        h(
          'section',
          { class: 'mail-section' },
          h('div', { class: 'section-title' }, starred.length ? '其他邮件' : '按时间' + (desc ? '从晚到早' : '从早到晚')),
          h('div', { class: 'mail-list' }, rest.map((e) => mailRow(t, e)))
        )
      );
    }
    return out;
  }

  function emptyDetail() {
    const has = Store.teachers(ui.mode).length > 0;
    const w = wordsFor(ui.mode);
    return h(
      'div',
      { class: 'detail-empty' },
      h(
        'div',
        null,
        h('div', { class: 'big-icon' }, icon(kindOf(ui.mode) === 'apply' ? 'globe' : 'mail')),
        h('h2', null, has ? w.pick : w.first),
        h('p', null, has ? w.pickHint : w.firstHint),
        has ? null : h('button', { class: 'btn btn-primary', type: 'button', onclick: () => openForm(null) }, icon('plus'), w.add),
        has || Store.sampleCount() ? null : h('p', { class: 'detail-empty-alt' }, '或者', linkBtn('载入示例数据', loadSample), '，先看看效果。')
      )
    );
  }

  const addrButtons = (addrs) => addrs.map((a, i) => [i ? '、' : null, h('button', { class: 'addr', type: 'button', title: '点击复制', onclick: () => copyText(a) }, a)]);

  /** 老师详情：研究方向、工作邮箱、备注。 */
  function teacherInfo(t) {
    const addrs = Store.splitEmails(t.email);
    const fields = h('dl', { class: 'fields' });
    const addField = (label, value) => fields.append(h('dt', null, label), h('dd', { class: value ? '' : 'is-blank' }, value || '未填写'));
    addField('研究方向', t.research);
    fields.append(h('dt', null, '工作邮箱'), h('dd', { class: addrs.length ? '' : 'is-blank' }, addrs.length ? addrButtons(addrs) : '未填写'));
    addField('备注', t.note);

    const status = statusOf(Store.stats(t.id), t);
    const stageSeg = h(
      'div',
      { class: 'result-seg', role: 'group', 'aria-label': '套磁进展' },
      STAGES.map((s) =>
        h(
          'button',
          { class: 'result-btn ' + s.tone + (t.stage === s.key ? ' is-on' : ''), type: 'button', 'aria-pressed': t.stage === s.key ? 'true' : 'false', 'data-fk': 'stage-' + s.key, onclick: () => setStage(t, s.key) },
          s.label
        )
      )
    );

    const out = [
      h(
        'header',
        { class: 'detail-head' },
        h('div', null, h('div', { class: 'detail-school' }, t.school), h('h1', { class: 'detail-name' }, t.name, sampleTag(t))),
        detailActions(t, '删除这位老师')
      ),
    ];
    if (status.key === 'follow') {
      out.push(
        h(
          'div',
          { class: 'notice' },
          '上一封邮件发出已经 ' + status.days + ' 天，还没有收到回复，可以发一封跟进邮件了。',
          linkBtn('打开跟进信模板', () => openTemplates(t, 'followup'))
        )
      );
    }
    out.push(
      h(
        'section',
        { class: 'apply-panel' },
        h(
          'div',
          { class: 'apply-row' },
          h('div', { class: 'apply-label' }, '进展'),
          h(
            'div',
            { class: 'apply-value' },
            stageSeg,
            h('div', { class: 'apply-note' }, t.stage && t.stageAt ? '更新于 ' + fmtDate(t.stageAt) : '老师给了明确答复后在这里记一下，列表里一眼就能看出谁有戏。')
          )
        ),
        h('div', { class: 'apply-row' }, h('div', { class: 'apply-label' }, '日程'), h('div', { class: 'apply-value' }, scheduleRow(t)))
      ),
      fields
    );
    if (!addrs.length) {
      out.push(h('div', { class: 'notice' }, '还没有填写工作邮箱，无法从 Gmail 找到你们的邮件。', h('button', { class: 'btn-link', type: 'button', onclick: () => openForm(t) }, '去填写')));
    }
    return out;
  }

  /* ---------- 日程：面试、夏令营、宣讲会等（三种类型通用） ---------- */

  const EVENT_PRESETS = {
    teacher: ['面试', '线上交流', '夏令营', '预推免面试', '笔试'],
    apply: ['面试', '宣讲会', '回复 offer 截止', '交留位费截止'],
  };

  /** 详情页里“日程”那一行的内容。 */
  function scheduleRow(t) {
    const ev = eventInfo(t);
    const isApply = kindOf(t.mode) === 'apply';
    if (!ev) {
      return [
        h('div', { class: 'apply-status' }, h('span', null, isApply ? '收到面试邀请或有其他要按时参加的安排时，把时间记在这里。' : '约好了面试、线上交流或夏令营的时间，就记在这里。'), h('span', { class: 'apply-note' }, '首页会提前提醒，还能加进日历。')),
        h('div', { class: 'apply-buttons' }, h('button', { class: 'btn btn-sm', type: 'button', 'data-fk': 'event-add', onclick: () => openSchedule(t) }, icon('clock'), '添加日程')),
      ];
    }
    return [
      h('div', { class: 'apply-status' }, chip(ev.when, ev.tone), h('span', null, ev.label + ' · ' + ev.full)),
      h(
        'div',
        { class: 'apply-buttons' },
        ev.past ? null : h('button', { class: 'btn btn-sm', type: 'button', onclick: () => exportSchedule(t) }, icon('calendar'), '加入日历'),
        ev.past && !isApply ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openTemplates(t, 'thanks') }, icon('mail'), '感谢信模板') : null,
        h('button', { class: 'btn btn-sm', type: 'button', 'data-fk': 'event-edit', onclick: () => openSchedule(t) }, icon('edit'), '修改'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => clearSchedule(t) }, ev.past ? '清除' : '取消日程')
      ),
    ];
  }

  function clearSchedule(t) {
    Store.updateTeacher(t.id, { eventAt: 0, eventLabel: '' });
    toast('日程已清除');
  }

  function openSchedule(t) {
    const isApply = kindOf(t.mode) === 'apply';
    const presets = EVENT_PRESETS[isApply ? 'apply' : 'teacher'];
    openDialog(t.eventAt ? '修改日程' : '添加日程', (close) => {
      const labelInput = h('input', { type: 'text', value: t.eventLabel || presets[0], maxLength: 40, required: true, autofocus: !t.eventAt });
      // 默认填“明天上午 10 点”，省得从空白开始选
      const tomorrow = new Date(dayStart(Date.now()) + DAY + 10 * 3600000).getTime();
      const whenInput = h('input', { type: 'datetime-local', value: toLocalInput(t.eventAt || tomorrow), required: true });
      // 对方按别的时区给的时间：选一下是哪里的时间，保存时换算成本地时间
      const zoneSelect = h('select', null, ZONES.map((z) => h('option', { value: z.id }, z.label)));
      const zoneHint = h('span', { class: 'field-hint' });
      const paintZone = () => {
        const at = zonedTime(whenInput.value, zoneSelect.value);
        zoneHint.textContent =
          zoneSelect.value && Number.isFinite(at) ? '换算成你这里的时间：' + fmtEvent(at) + '。保存的是换算后的时间。' : '对方给的是其他时区的时间（比如“伦敦时间上午 10 点”）时，在右边选一下，会自动换算。';
      };
      whenInput.addEventListener('input', paintZone);
      zoneSelect.addEventListener('change', paintZone);
      paintZone();
      const picks = h(
        'div',
        { class: 'pick-row' },
        presets.map((p) =>
          h(
            'button',
            {
              class: 'pick',
              type: 'button',
              onclick: () => {
                labelInput.value = p;
                whenInput.focus();
              },
            },
            p
          )
        )
      );
      return h(
        'form',
        {
          onsubmit: (ev) => {
            ev.preventDefault();
            const label = labelInput.value.trim();
            const at = zonedTime(whenInput.value, zoneSelect.value);
            if (!label || !Number.isFinite(at)) return;
            Store.updateTeacher(t.id, { eventAt: at, eventLabel: label });
            close();
            toast('已记下：' + label + '，' + fmtEvent(at) + (at < Date.now() ? '（这个时间已经过去了）' : ''), at < Date.now() ? 'note' : undefined);
          },
        },
        h(
          'div',
          { class: 'dialog-body' },
          h('div', { class: 'field' }, h('span', { class: 'field-label' }, (isApply ? t.school : t.school + ' ' + t.name) + ' · 是什么安排'), labelInput, picks),
          h('div', { class: 'field-row' }, field('时间', whenInput), field('这是哪里的时间', zoneSelect)),
          zoneHint
        ),
        h('div', { class: 'dialog-foot' }, h('button', { class: 'btn', type: 'button', onclick: close }, '取消'), h('button', { class: 'btn btn-primary', type: 'submit' }, '保存'))
      );
    });
  }

  /** 把一条记录的日程做成日历里的一项（给 Exporter.ics 用）。 */
  function scheduleEvent(t) {
    const isApply = kindOf(t.mode) === 'apply';
    return {
      uid: t.id + '-event@taoci-helper',
      start: t.eventAt,
      minutes: 60,
      title: (t.eventLabel || '日程') + '：' + (isApply ? t.school + ' · ' + t.name : t.school + ' ' + t.name),
      description: [isApply ? '项目：' + t.name : t.research ? '研究方向：' + t.research : null, t.note ? '备注：' + t.note : null, '时长按 1 小时预留，请按实际安排调整。', '由套磁助手导出']
        .filter(Boolean)
        .join('\n'),
      modifiedAt: t.updatedAt,
    };
  }

  function exportSchedule(t) {
    if (!t.eventAt) return;
    download('日程-' + safeFileName(t.school + '-' + (t.eventLabel || '日程')) + '.ics', Exporter.ics([scheduleEvent(t)], '套磁助手日程'), 'text/calendar');
    toast('已导出这个日程。打开下载的文件，或在日历应用里选「导入」；提前 1 天和提前 1 小时会各提醒一次。', 'note');
  }

  function detailActions(t, deleteLabel) {
    return h(
      'div',
      { class: 'detail-actions' },
      starBtn(t.starred, '取消重点标记', '标为重点', () => Store.toggleTeacherStar(t.id)),
      h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openForm(t) }, icon('edit'), '修改'),
      iconBtn('trash', deleteLabel, () => askDelete(t), 'is-danger')
    );
  }

  /* ---------- 海外申请详情：排名、投递、录取结果 ---------- */

  const HINT_LABEL = { interview: '面试邀请', offer: '录取通知', waitlist: '候补通知', reject: '未录取的通知' };

  function mailLink(e) {
    const href = mailHref(e);
    const text = '「' + clip(e.subject || '（无主题）', 60) + '」';
    return href ? h('a', { class: 'inline-link', href, target: '_blank', rel: 'noopener noreferrer', title: '在 Gmail 中打开这封邮件' }, text) : text;
  }

  function rankBadges(t) {
    const r = Abroad.rankings(t);
    if (r.none) return h('span', { class: 'rank is-none', title: 'QS' + (r.us ? ' 和 U.S. News ' : ' ') + '都没有上榜' }, h('b', null, '排名'), '无');
    return r.items.map((x) => h('span', { class: 'rank' + (x.value ? '' : ' is-none'), title: x.edition }, h('b', null, x.label), Abroad.rankText(x.value)));
  }

  function setResult(t, key) {
    if (t.result === key) return;
    Store.updateTeacher(t.id, { result: key, resultAt: Date.now() });
    toast('录取结果已更新为「' + Abroad.resultOf(key).label + '」');
  }

  function setStage(t, key) {
    if (t.stage === key) return;
    Store.updateTeacher(t.id, { stage: key, stageAt: Date.now() });
    toast('进展已更新为「' + stageOf(key).label + '」');
  }

  /* ---------- 申请材料清单 ---------- */

  function toggleMaterial(t, materialId) {
    Store.updateTeacher(t.id, { materials: t.materials.map((m) => (m.id === materialId ? { id: m.id, label: m.label, done: !m.done } : m)) });
  }

  function useDefaultMaterials(t) {
    Store.updateTeacher(t.id, { materials: Abroad.MATERIALS.map((label) => ({ label, done: false })) });
    toast('已加入常用材料，可以点「编辑清单」按这个项目的要求增删');
  }

  /** 编辑清单：一行一项。行数没变时按位置对应（改名不会丢掉已经打的勾），否则按名称对应。 */
  function openMaterialsEditor(t) {
    openDialog('编辑材料清单', (close) => {
      const old = t.materials;
      const box = h('textarea', { class: 'list-editor', spellcheck: false, value: (old.length ? old.map((m) => m.label) : Abroad.MATERIALS).join('\n'), autofocus: true });
      return h(
        'form',
        {
          onsubmit: (ev) => {
            ev.preventDefault();
            const labels = box.value
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean)
              .slice(0, Store.MAX_MATERIALS);
            const samePlaces = labels.length === old.length;
            const byLabel = new Map(old.map((m) => [m.label, m]));
            Store.updateTeacher(t.id, {
              materials: labels.map((label, i) => {
                const prev = samePlaces ? old[i] : byLabel.get(label);
                return { id: prev ? prev.id : '', label, done: prev ? prev.done : false };
              }),
            });
            close();
            toast(labels.length ? '清单已保存，共 ' + labels.length + ' 项' : '清单已清空');
          },
        },
        h(
          'div',
          { class: 'dialog-body' },
          field(t.school + ' · ' + t.name, box, '每行一项，最多 ' + Store.MAX_MATERIALS + ' 项。推荐信可以按推荐人分开写，比如「推荐信 · 王老师」，谁交了就勾谁。')
        ),
        h('div', { class: 'dialog-foot' }, h('button', { class: 'btn', type: 'button', onclick: close }, '取消'), h('button', { class: 'btn btn-primary', type: 'submit' }, '保存'))
      );
    });
  }

  function applyInfo(t, emails) {
    const uni = Abroad.byId(t.uniId);
    const sub = Abroad.submission(t, emails);
    const hint = Abroad.hint(t, emails);
    const patterns = Store.splitEmails(t.email);
    const rk = Abroad.rankings(t);
    const checking = ui.checking === t.id;
    const out = [];

    const headLine = [t.country, uni && uni.en !== t.school ? uni.en : null].filter(Boolean).join(' · ');
    out.push(
      h(
        'header',
        { class: 'detail-head' },
        h('div', null, h('div', { class: 'detail-school' }, headLine || '海外申请'), h('h1', { class: 'detail-name' }, t.school, sampleTag(t)), h('div', { class: 'detail-sub' }, t.name)),
        detailActions(t, '删除这份申请')
      )
    );

    if (hint) {
      const label = hint.result ? HINT_LABEL[hint.result] : '';
      out.push(
        h(
          'div',
          { class: 'notice is-info' },
          h('span', null, '可能有新进展：' + fmtDate(hint.email.date) + ' 收到 ', mailLink(hint.email), label ? '，看起来像' + label + '。' : '。'),
          hint.result ? h('button', { class: 'btn-link', type: 'button', onclick: () => setResult(t, hint.result) }, '更新为「' + Abroad.resultOf(hint.result).label + '」') : null,
          h('button', { class: 'btn-link', type: 'button', onclick: () => Store.updateTeacher(t.id, { hintAt: Date.now() }) }, '知道了')
        )
      );
    }

    /* 排名 */
    const rankNote = uni
      ? '排名版本：' + rk.items.map((x) => x.edition).join('、') + (rk.us ? '（U.S. News 只收录全美大学前 100 名）' : '') + '。有出入时可以点「修改」手动更正。'
      : '内置院校库里没有找到这所学校，排名可以点「修改」手动填写；没有上榜就留空。';

    /* 投递 */
    let subChip;
    let subText;
    if (sub.state === 'confirmed') {
      subChip = chip('已确认投递', 'is-good');
      subText = [fmtDate(sub.email.date) + ' 收到确认邮件 ', mailLink(sub.email)];
    } else if (sub.state === 'marked') {
      subChip = chip('已标记投递', 'is-wait');
      subText = (sub.at ? fmtDate(sub.at) + ' 手动标记，' : '') + '还没有找到学校的确认邮件。';
    } else {
      subChip = chip('未投递', '');
      subText = '提交网申后点「检查投递」，从 Gmail 里确认学校有没有收到。';
    }

    const applyBtn = t.applyUrl
      ? h('a', { class: 'btn btn-sm btn-primary', href: t.applyUrl, target: '_blank', rel: 'noopener noreferrer', title: t.applyUrl }, '去网申', icon('external'))
      : h('a', { class: 'btn btn-sm', href: Abroad.searchUrl(t), target: '_blank', rel: 'noopener noreferrer', title: '还没有保存网申地址，先搜索这所学校的研究生申请页面' }, icon('search'), '查找网申入口');

    const checkBtn = h(
      'button',
      { class: 'btn btn-sm' + (checking ? ' is-spinning' : ''), type: 'button', disabled: checking || ui.syncing, title: '从 Gmail 查找这所学校发来的投递确认邮件', onclick: () => checkSubmission(t) },
      icon('refresh'),
      checking ? '检查中…' : '检查投递'
    );

    const markBtn =
      sub.state === 'confirmed'
        ? null
        : h(
            'button',
            {
              class: 'btn btn-sm',
              type: 'button',
              onclick: () => Store.updateTeacher(t.id, t.submitted ? { submitted: false, submittedAt: 0 } : { submitted: true, submittedAt: Date.now() }),
            },
            t.submitted ? '取消标记' : [icon('check'), '标记为已投递']
          );

    /* 录取结果 */
    const resultSeg = h(
      'div',
      { class: 'result-seg', role: 'group', 'aria-label': '录取结果' },
      Abroad.RESULTS.map((r) =>
        h(
          'button',
          { class: 'result-btn ' + r.tone + (t.result === r.key ? ' is-on' : ''), type: 'button', 'aria-pressed': t.result === r.key ? 'true' : 'false', 'data-fk': 'result-' + r.key, onclick: () => setResult(t, r.key) },
          r.label
        )
      )
    );

    /* 材料 */
    const mat = Abroad.progress(t);
    const hasList = mat.total > 0;
    const allReady = hasList && mat.done === mat.total;
    const matRow = [
      h(
        'div',
        { class: 'apply-status' },
        hasList ? chip(allReady ? '材料齐了' : '已备齐 ' + mat.done + '/' + mat.total, allReady ? 'is-good' : mat.done ? 'is-wait' : '') : null,
        h('span', null, hasList ? (allReady ? '可以去提交网申了。' : '备好一项勾一项。') : '还没有材料清单。列一张清单，备好一项勾一项，就不会漏交。')
      ),
      hasList
        ? h(
            'div',
            { class: 'check-list' },
            t.materials.map((m) =>
              h('label', { class: 'check' + (m.done ? ' is-done' : '') }, h('input', { type: 'checkbox', checked: m.done, 'data-fk': 'mat-' + m.id, onchange: () => toggleMaterial(t, m.id) }), h('span', null, m.label))
            )
          )
        : null,
      h(
        'div',
        { class: 'apply-buttons' },
        hasList ? null : h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => useDefaultMaterials(t) }, icon('check'), '使用常用清单'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openMaterialsEditor(t) }, icon('edit'), hasList ? '编辑清单' : '自己写')
      ),
    ];

    const row = (label, ...kids) => h('div', { class: 'apply-row' }, h('div', { class: 'apply-label' }, label), h('div', { class: 'apply-value' }, kids));
    out.push(
      h(
        'section',
        { class: 'apply-panel' },
        row('排名', h('div', { class: 'rank-list' }, rankBadges(t)), h('div', { class: 'apply-note' }, rankNote)),
        row(
          '档位',
          h(
            'div',
            { class: 'result-seg', role: 'group', 'aria-label': '选校档位' },
            TIERS.map((x) =>
              h(
                'button',
                {
                  class: 'result-btn ' + x.tone + (t.tier === x.key ? ' is-on' : ''),
                  type: 'button',
                  'aria-pressed': t.tier === x.key ? 'true' : 'false',
                  'data-fk': 'tier-' + x.key,
                  onclick: () => t.tier !== x.key && Store.updateTeacher(t.id, { tier: x.key }),
                },
                x.label
              )
            )
          ),
          h(
            'div',
            { class: 'apply-note' },
            '按录取把握分一下档，冲刺、主申、保底各有几所，心里有数。现在：' +
              TIERS.filter((x) => x.key)
                .map((x) => x.label + ' ' + Store.teachers(t.mode).filter((y) => y.tier === x.key).length)
                .join(' · ') +
              ' 所。'
          )
        ),
        row('材料', matRow),
        row(
          '投递',
          h('div', { class: 'apply-status' }, subChip, h('span', null, subText)),
          h('div', { class: 'apply-buttons' }, applyBtn, checkBtn, markBtn),
          t.applyUrl ? null : h('div', { class: 'apply-note' }, '找到网申页面后，点「修改」把地址存下来，之后就能一键直达。')
        ),
        row('日程', scheduleRow(t)),
        row('录取结果', resultSeg, t.resultAt ? h('div', { class: 'apply-note' }, '更新于 ' + fmtDate(t.resultAt)) : null)
      )
    );

    /* 其他资料 */
    const fields = h('dl', { class: 'fields' });
    const left = leftText(t.deadline);
    fields.append(
      h('dt', null, '截止日期'),
      h(
        'dd',
        { class: t.deadline ? '' : 'is-blank' },
        t.deadline
          ? [fmtDate(Abroad.deadlineTime(t.deadline)) + (left ? '（' + left + '）' : '') + ' ', Abroad.daysLeft(t.deadline) >= 0 ? linkBtn('加入日历', () => exportCalendar([t])) : null]
          : '未填写'
      )
    );
    fields.append(
      h('dt', null, '网申地址'),
      h('dd', { class: t.applyUrl ? '' : 'is-blank' }, t.applyUrl ? h('a', { class: 'inline-link', href: t.applyUrl, target: '_blank', rel: 'noopener noreferrer' }, t.applyUrl.replace(/^https?:\/\//i, '')) : '未填写')
    );
    fields.append(h('dt', null, '学校邮箱'), h('dd', { class: patterns.length ? '' : 'is-blank' }, patterns.length ? addrButtons(patterns) : '未填写'));
    fields.append(h('dt', null, '备注'), h('dd', { class: t.note ? '' : 'is-blank' }, t.note || '未填写'));
    out.push(fields);

    if (!patterns.length) {
      out.push(
        h(
          'div',
          { class: 'notice' },
          Abroad.mailPhrase(t) ? '还没有填写学校的邮箱域名，现在只能按学校英文名查找确认邮件，可能找不全。' : '还没有填写学校的邮箱域名，无法从 Gmail 找到这所学校的邮件。',
          h('button', { class: 'btn-link', type: 'button', onclick: () => openForm(t) }, '去填写')
        )
      );
    }
    return out;
  }

  function updateDetail() {
    const t = ui.teacherId ? Store.teacher(ui.teacherId) : null;
    shell.root.classList.toggle('has-detail', !!t);

    if (!t) {
      document.title = Store.MODES[ui.mode].label + ' · 套磁助手';
      shell.detail.replaceChildren(emptyDetail());
      shownTeacherId = null;
      trans.clear();
      return;
    }
    if (shownTeacherId !== t.id) trans.clear();

    const isApply = kindOf(t.mode) === 'apply';
    document.title = (isApply ? t.school : t.name) + ' · 套磁助手';

    const emails = Store.emails(t.id);
    const info = isApply ? applyInfo(t, emails) : teacherInfo(t);
    const desc = Store.settings().emailSort === 'desc';
    if (desc) emails.reverse();

    // 整个详情会重画，重画前记下焦点在哪个控件上（带 data-fk 的），画完放回去，键盘操作不会断
    const active = document.activeElement;
    const focusKey = shownTeacherId === t.id && active && shell.detail.contains(active) ? active.getAttribute('data-fk') : null;

    shell.detail.replaceChildren(
      // 换了一条记录才播放进场动画；同一条记录的数据变化只是原地重画
      h('div', { class: 'detail-inner' + (shownTeacherId !== t.id ? ' is-entering' : '') }, h('button', { class: 'back-btn', type: 'button', onclick: backToList }, icon('back'), wordsFor(t.mode).all), info, mailBlock(t, emails, desc))
    );

    if (focusKey) {
      const again = shell.detail.querySelector('[data-fk="' + CSS.escape(focusKey) + '"]');
      if (again) again.focus({ preventScroll: true });
    }

    if (shownTeacherId !== t.id) {
      shell.detail.scrollTop = 0;
      shownTeacherId = t.id;
    }
  }

  /* ====================================================================
   * 添加 / 修改 / 删除
   * ==================================================================== */

  function openTeacherForm(existing) {
    const t = existing || {};
    const modeLabel = Store.MODES[existing ? existing.mode : ui.mode].label;

    openDialog(existing ? '修改老师信息' : '添加老师 · ' + modeLabel, (close) => {
      const school = h('input', { type: 'text', required: true, maxLength: 100, value: t.school || '', placeholder: '例如：清华大学', autofocus: !existing });
      const name = h('input', { type: 'text', required: true, maxLength: 60, value: t.name || '', placeholder: '例如：张三' });
      const email = h('input', {
        type: 'text',
        inputMode: 'email',
        maxLength: 300,
        value: t.email || '',
        placeholder: 'zhangsan@tsinghua.edu.cn',
        spellcheck: false,
        autocomplete: 'off',
        oninput: () => email.setCustomValidity(''),
      });
      const research = h('input', { type: 'text', maxLength: 200, value: t.research || '', placeholder: '例如：计算机视觉、多模态学习' });
      const note = h('textarea', { maxLength: 2000, value: t.note || '', placeholder: '例如：9 月初发了第一封邮件；组里今年有 2 个名额' });
      const warn = h('div', { class: 'notice', hidden: true });
      const submitBtn = h('button', { class: 'btn btn-primary', type: 'submit' }, existing ? '保存' : '添加');
      let dupShown = '';

      const form = h(
        'form',
        {
          onsubmit: (ev) => {
            ev.preventDefault();
            const addrs = Store.splitEmails(email.value);
            const bad = addrs.find((a) => !EMAIL_RE.test(a));
            if (bad) {
              email.setCustomValidity('邮箱格式不正确：' + bad);
              email.reportValidity();
              return;
            }
            // 同一个邮箱已经记过：先提醒一次，再点一次才添加
            const dup = existing ? null : Store.teachers(ui.mode).find((x) => Store.splitEmails(x.email).some((a) => addrs.indexOf(a) !== -1));
            if (dup && dupShown !== dup.id) {
              dupShown = dup.id;
              warn.textContent = '这个邮箱已经记在「' + dup.school + ' ' + dup.name + '」名下了。确实是另一位老师的话，再点一次「仍然添加」。';
              warn.hidden = false;
              submitBtn.textContent = '仍然添加';
              return;
            }
            const data = {
              school: school.value,
              name: name.value,
              email: addrs.join(', '),
              research: research.value,
              note: note.value,
            };
            if (!data.school.trim() || !data.name.trim()) return;
            close();
            if (existing) {
              Store.updateTeacher(existing.id, data);
              toast('已保存');
            } else {
              const created = Store.addTeacher(ui.mode, data);
              go(ui.mode, created.id);
              toast('已添加 ' + created.name + ' 老师');
            }
          },
        },
        h(
          'div',
          { class: 'dialog-body' },
          field('学校名称', school),
          field('老师姓名', name),
          field('工作邮箱', email, '用来在 Gmail 里找出你们的往来邮件；老师有多个邮箱时用逗号隔开。'),
          field('研究方向', research, null, true),
          field('备注', note, null, true),
          warn
        ),
        h('div', { class: 'dialog-foot is-spread' }, existing ? null : batchLink(close), h('button', { class: 'btn', type: 'button', onclick: close }, '取消'), submitBtn)
      );
      return form;
    });
  }

  /* ---------- 海外申请：选学校，自动记下排名 ---------- */

  function openApplyForm(existing) {
    const t = existing || {};

    openDialog(
      existing ? '修改申请' : '添加申请 · 海外院校',
      (close) => {
        let uniId = t.uniId || '';
        const startUni = Abroad.byId(uniId);
        // 邮箱域名和网申地址如果还是院校库带出来的值，换学校时跟着换；使用者改过就不再动
        let autoMail = !t.email || (!!startUni && t.email === startUni.domain);
        let autoUrl = !t.applyUrl || (!!startUni && t.applyUrl === startUni.apply);
        let options = [];
        let active = -1;

        const school = h('input', {
          type: 'text',
          required: true,
          maxLength: 100,
          value: t.school || '',
          placeholder: '输入中文名、英文名或缩写，例如：港大 / Stanford / UCL',
          autocomplete: 'off',
          spellcheck: false,
          autofocus: !existing,
          role: 'combobox',
          'aria-autocomplete': 'list',
          'aria-expanded': 'false',
        });
        const acList = h('div', { class: 'ac-list', role: 'listbox', hidden: true });
        const pickedHint = h('span', { class: 'field-hint' });

        const country = h('input', { type: 'text', maxLength: 40, value: t.country || '', placeholder: '例如：美国', autocomplete: 'off' });
        country.setAttribute('list', 'taoci-countries');
        const rankInput = (value) => {
          const input = h('input', { type: 'text', maxLength: 12, value: value || '', placeholder: '未上榜留空', autocomplete: 'off', oninput: () => input.setCustomValidity('') });
          return input;
        };
        const qs = rankInput(t.qs);
        const usnews = rankInput(t.usnews);
        const usField = field('U.S. News 排名', usnews);

        const program = h('input', { type: 'text', required: true, maxLength: 120, value: t.name || '', placeholder: '例如：MSc Computer Science' });
        const applyUrl = h('input', {
          type: 'url',
          maxLength: 1000,
          value: t.applyUrl || '',
          placeholder: 'https://…',
          oninput: () => {
            autoUrl = false;
            applyUrl.setCustomValidity('');
          },
        });
        const deadline = h('input', { type: 'date', value: t.deadline || '' });
        const email = h('input', {
          type: 'text',
          maxLength: 300,
          value: t.email || '',
          placeholder: '例如：stanford.edu',
          spellcheck: false,
          autocomplete: 'off',
          oninput: () => {
            autoMail = false;
            email.setCustomValidity('');
          },
        });
        const note = h('textarea', { maxLength: 2000, value: t.note || '', placeholder: '例如：需要 2 封推荐信；托福 100；已联系 XX 教授' });
        const warn = h('div', { class: 'notice', hidden: true });
        const submitBtn = h('button', { class: 'btn btn-primary', type: 'submit' }, existing ? '保存' : '添加');
        let dupShown = '';

        const syncUS = () => {
          usField.hidden = !Abroad.isUS(country.value);
        };
        country.addEventListener('input', syncUS);

        function describe() {
          const u = Abroad.byId(uniId);
          if (!u) {
            pickedHint.textContent = '内置院校库收录了 ' + Abroad.count + ' 所中国大陆以外的院校；找不到时直接填写学校名，排名手动输入即可。';
            return;
          }
          const r = Abroad.rankings(u);
          pickedHint.textContent = '已从院校库填入：' + u.en + ' · ' + (r.none ? '排名：无' : r.items.map((x) => x.edition + ' ' + Abroad.rankText(x.value)).join('、'));
        }

        function hideOptions() {
          options = [];
          active = -1;
          acList.hidden = true;
          acList.replaceChildren();
          school.setAttribute('aria-expanded', 'false');
        }

        function pick(u) {
          uniId = u.id;
          school.value = u.zh;
          country.value = u.country;
          qs.value = u.qs;
          usnews.value = u.usnews;
          if (autoMail || !email.value.trim()) {
            email.value = u.domain;
            autoMail = true;
          }
          if (autoUrl || !applyUrl.value.trim()) {
            applyUrl.value = u.apply;
            autoUrl = true;
          }
          [qs, usnews, email, applyUrl].forEach((x) => x.setCustomValidity(''));
          hideOptions();
          syncUS();
          describe();
          program.focus();
        }

        function paintOptions() {
          acList.replaceChildren(
            ...(options.length
              ? options.map((u, i) =>
                  h(
                    'button',
                    { class: 'ac-item' + (i === active ? ' is-active' : ''), type: 'button', role: 'option', 'aria-selected': i === active ? 'true' : 'false', onmousedown: (ev) => ev.preventDefault(), onclick: () => pick(u) },
                    h('span', { class: 'ac-main' }, h('strong', null, u.zh), h('span', { class: 'ellipsis' }, u.en)),
                    h('span', { class: 'ac-side' }, u.country + ' · ' + Abroad.rankLine(u))
                  )
                )
              : [h('div', { class: 'ac-empty' }, '院校库里没有找到。可以直接用这个名字，排名手动填写（没有上榜就留空）。')])
          );
          acList.hidden = false;
          school.setAttribute('aria-expanded', 'true');
        }

        school.addEventListener('input', () => {
          const u = Abroad.byId(uniId);
          if (u && school.value.trim() !== u.zh) uniId = '';
          describe();
          if (!school.value.trim()) {
            hideOptions();
            return;
          }
          options = Abroad.search(school.value, 8);
          active = -1;
          paintOptions();
        });
        school.addEventListener('keydown', (ev) => {
          if (acList.hidden) return;
          if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
            if (!options.length) return;
            ev.preventDefault();
            active = (active + (ev.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
            paintOptions();
          } else if (ev.key === 'Enter' && active >= 0) {
            ev.preventDefault();
            pick(options[active]);
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            hideOptions();
          }
        });
        school.addEventListener('blur', () => setTimeout(hideOptions, 120));

        const fail = (input, message) => {
          input.setCustomValidity(message);
          input.reportValidity();
        };

        const form = h(
          'form',
          {
            onsubmit: (ev) => {
              ev.preventDefault();
              if (!school.value.trim() || !program.value.trim()) return;

              // 没有从下拉里选、但名字正好是库里的学校：也把排名带上
              if (!uniId) {
                const u = Abroad.findByName(school.value);
                if (u) {
                  uniId = u.id;
                  if (!country.value.trim()) country.value = u.country;
                  if (!qs.value.trim()) qs.value = u.qs;
                  if (!usnews.value.trim()) usnews.value = u.usnews;
                  if (!email.value.trim()) email.value = u.domain;
                  if (!applyUrl.value.trim()) applyUrl.value = u.apply;
                }
              }

              const isUS = Abroad.isUS(country.value);
              const badRank = [qs, isUS ? usnews : null].find((x) => x && x.value.trim() && !RANK_RE.test(x.value.trim()));
              if (badRank) return fail(badRank, '排名只能填数字或区间，例如 15、801-850、1401+；没有上榜就留空');

              const url = applyUrl.value.trim();
              if (url && !/^https?:\/\//i.test(url)) return fail(applyUrl, '请填写以 http:// 或 https:// 开头的网址');

              const patterns = Store.splitEmails(email.value).map((p) => p.replace(/^@/, '').replace(/^www\./, ''));
              const badPattern = patterns.find((p) => !EMAIL_RE.test(p) && !DOMAIN_RE.test(p));
              if (badPattern) return fail(email, '请填写邮箱域名（如 stanford.edu）或完整邮箱：' + badPattern);

              // 同一所学校的同一个项目已经记过：先提醒一次，再点一次才添加
              const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
              const dup = existing ? null : Store.teachers(ui.mode).find((x) => same(x.school, school.value) && same(x.name, program.value));
              if (dup && dupShown !== dup.id) {
                dupShown = dup.id;
                warn.textContent = '「' + dup.school + ' · ' + dup.name + '」已经在列表里了。确实要再记一份的话，再点一次「仍然添加」。';
                warn.hidden = false;
                submitBtn.textContent = '仍然添加';
                return;
              }

              const data = {
                uniId,
                school: school.value,
                name: program.value,
                country: country.value,
                qs: qs.value,
                usnews: isUS ? usnews.value : '',
                applyUrl: url,
                deadline: deadline.value,
                email: patterns.join(', '),
                note: note.value,
              };
              close();
              if (existing) {
                Store.updateTeacher(existing.id, data);
                toast('已保存');
              } else {
                // 新申请自带一份常用材料清单，之后可以按项目要求增删
                data.materials = Abroad.MATERIALS.map((label) => ({ label, done: false }));
                const created = Store.addTeacher(ui.mode, data);
                go(ui.mode, created.id);
                toast('已添加 ' + created.school + ' 的申请');
              }
            },
          },
          h(
            'div',
            { class: 'dialog-body' },
            h('datalist', { id: 'taoci-countries' }, Abroad.countries.map((c) => h('option', { value: c }))),
            field('学校', [school, acList, pickedHint]),
            h('div', { class: 'field-row is-rank' }, field('国家 / 地区', country), field('QS 排名', qs), usField),
            field('申请项目', program, '同一所学校申请多个项目时，分别添加。'),
            h('div', { class: 'field-row is-url' }, field('网申地址', applyUrl, null, true), field('截止日期', deadline, null, true)),
            field('学校邮箱域名', email, '用来在 Gmail 里找这所学校发来的邮件（投递确认、结果通知）。可以填域名或完整邮箱，多个用逗号隔开。', true),
            field('备注', note, null, true),
            warn
          ),
          h('div', { class: 'dialog-foot is-spread' }, existing ? null : batchLink(close), h('button', { class: 'btn', type: 'button', onclick: close }, '取消'), submitBtn)
        );

        syncUS();
        describe();
        return form;
      },
      true
    );
  }

  function askDelete(t) {
    const isApply = kindOf(t.mode) === 'apply';
    const n = Store.emails(t.id).length;
    const records = n ? '和 ' + n + ' 条邮件记录（含重点标记）' : '';
    confirmDialog({
      title: isApply ? '删除这份申请？' : '删除 ' + t.name + ' 老师？',
      message: isApply
        ? '这会同时删除「' + t.school + ' · ' + t.name + '」的资料、录取结果、备注' + records + '。删错了可以在随后弹出的提示里点「撤销」，提示消失后就无法恢复了。Gmail 里的邮件本身不受影响。'
        : '这会同时删除这位老师的资料、备注' + records + '。删错了可以在随后弹出的提示里点「撤销」，提示消失后就无法恢复了。Gmail 里的邮件本身不受影响。',
      confirmLabel: '删除',
      danger: true,
      onConfirm: () => {
        const viewing = ui.teacherId === t.id;
        const snapshot = Store.deleteTeacher(t.id);
        if (viewing) go(ui.mode);
        toast(isApply ? '已删除 ' + t.school + ' 的申请' : '已删除 ' + t.name + ' 老师', 'note', {
          label: '撤销',
          onclick: () => {
            if (Store.restoreTeacher(snapshot)) toast('已恢复');
          },
        });
      },
    });
  }

  /* ====================================================================
   * 套磁邮件模板
   * ==================================================================== */

  /**
   * 首次联系 / 跟进 / 感谢回复的模板。kind 不传时按往来情况猜：
   * 还没发过信 → 首次联系；老师刚回复 → 感谢回复；其余 → 跟进。
   */
  function openTemplates(t, kind) {
    const emails = Store.emails(t.id); // 从早到晚
    const lastOf = (dir) => {
      for (let i = emails.length - 1; i >= 0; i--) if (emails[i].dir === dir) return emails[i];
      return null;
    };
    const lastMine = lastOf('me');
    const lastTheirs = lastOf('teacher');
    const stats = Store.stats(t.id);
    const addrs = Store.splitEmails(t.email);

    let current = kind || (!lastMine ? 'first' : stats.lastTalk && stats.lastTalk.dir === 'teacher' ? 'thanks' : 'followup');
    let lang = Templates.guessLang(t.name);
    let dirty = false;

    openDialog(
      '邮件模板 · ' + t.name,
      (close) => {
        const profile = Object.assign({}, Store.settings().profile);
        const subject = h('input', { type: 'text', maxLength: 300, oninput: () => (dirty = true) });
        const body = h('textarea', { class: 'tpl-body', spellcheck: false, oninput: () => (dirty = true) });

        const fill = () => {
          const out = Templates.build(current, lang, { mode: t.mode, name: t.name, research: t.research, me: profile, lastMine, lastTheirs });
          subject.value = out.subject;
          body.value = out.body;
          dirty = false;
        };

        const kindSeg = h('div', { class: 'result-seg', role: 'group', 'aria-label': '模板类型' });
        const langSeg = h('div', { class: 'result-seg', role: 'group', 'aria-label': '语言' });
        const paintSegs = () => {
          const seg = (el, list, value, set) =>
            el.replaceChildren(
              ...list.map((x) =>
                h('button', { class: 'result-btn' + (x.key === value ? ' is-on' : ''), type: 'button', 'aria-pressed': x.key === value ? 'true' : 'false', onclick: () => change(() => set(x.key)) }, x.label)
              )
            );
          seg(kindSeg, Templates.KINDS, current, (k) => (current = k));
          seg(langSeg, Templates.LANGS, lang, (k) => (lang = k));
        };
        // 换模板会重写标题和正文；已经手改过的话先问一句
        const change = (apply) => {
          const run = () => {
            apply();
            paintSegs();
            fill();
          };
          if (!dirty) run();
          else confirmDialog({ title: '换一个模板？', message: '你在当前内容上做的修改会被新模板覆盖。', confirmLabel: '换模板', onConfirm: run });
        };

        const profileInput = (key, placeholder) =>
          h('input', {
            type: 'text',
            maxLength: 60,
            value: profile[key],
            placeholder,
            autocomplete: 'off',
            onchange: (ev) => {
              profile[key] = ev.target.value.trim();
              Store.setSettings({ profile: Object.assign({}, profile) });
              if (!dirty) fill();
            },
          });
        const hasProfile = !!(profile.name || profile.school || profile.major);

        const compose = () => {
          const url = Gmail.composeUrl(addrs[0] || '', subject.value, body.value, Store.settings().gmailAddress);
          if (url.length > 6000) {
            toast('正文太长，没法直接带进 Gmail。请点「复制正文」，再到 Gmail 里粘贴。', 'note');
            return;
          }
          window.open(url, '_blank', 'noopener');
        };

        paintSegs();
        fill();

        return [
          h(
            'div',
            { class: 'dialog-body' },
            h('div', { class: 'tpl-bar' }, kindSeg, langSeg),
            h(
              'details',
              { class: 'tpl-me', open: !hasProfile },
              h('summary', null, '我的信息', h('span', null, hasProfile ? '已填写，会自动带入模板' : '填一次，以后每封信自动带入')),
              h('div', { class: 'field-row' }, field('姓名', profileInput('name', '李同学')), field('学校', profileInput('school', '示例大学')), field('专业', profileInput('major', '计算机科学与技术')))
            ),
            field('标题', subject),
            field('正文', body, '【】或 [ ] 里的内容需要换成你自己的。模板只是起点，请针对这位老师的研究方向改写，千篇一律的信很容易被忽略。')
          ),
          h(
            'div',
            { class: 'dialog-foot is-spread' },
            h('button', { class: 'btn', type: 'button', onclick: () => copyText(subject.value, '已复制标题') }, '复制标题'),
            h('button', { class: 'btn', type: 'button', onclick: () => copyText(body.value, '已复制正文') }, '复制正文'),
            h(
              'button',
              { class: 'btn btn-primary', type: 'button', title: '在新标签页打开 Gmail 的写信窗口，标题和正文已经填好；发不发由你决定', onclick: compose },
              '在 Gmail 中写信',
              icon('external')
            )
          ),
        ];
      },
      true
    );
  }

  /* ====================================================================
   * 导出：截止日期 → 日历，列表 → 表格
   * ==================================================================== */

  const safeFileName = (s) => String(s).replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40);

  /**
   * 把截止日期导出成日历文件。only 传一份申请的数组时只导出它；
   * 不传则导出当前列表里还没投递的全部申请（已经投了的不需要提醒）。
   */
  function exportCalendar(only) {
    const single = !!only;
    const all = only || Store.teachers(ui.mode);
    const isApply = kindOf(all.length ? all[0].mode : ui.mode) === 'apply';
    // 列表上的日历按钮：除了截止日期，还带上还没到的面试等日程
    const coming = single ? [] : all.filter((t) => t.eventAt > Date.now()).map(scheduleEvent);

    if (!isApply) {
      if (!coming.length) {
        toast('还没有记下面试或活动的时间。在老师的详情页点「添加日程」，就能导出到日历。', 'note');
        return;
      }
      download('套磁日程-' + todayStamp() + '.ics', Exporter.ics(coming, '套磁助手日程'), 'text/calendar');
      toast('已导出 ' + coming.length + ' 个日程。打开下载的文件，或在日历应用里选「导入」；提前 1 天和提前 1 小时会各提醒一次。', 'note');
      return;
    }

    const dated = all.filter((t) => t.deadline);
    if (!dated.length && !coming.length) {
      toast(single ? '这份申请还没有填写截止日期' : '还没有填写了截止日期的申请。点「修改」填上截止日期，就能导出到日历。', 'note');
      return;
    }
    const list = single ? dated : dated.filter((t) => statusFor(t).key === 'todo');
    if (!list.length && !coming.length) {
      toast('填了截止日期的申请都已经投递或有结果了，没有需要提醒的。', 'note');
      return;
    }

    const events = list.map((t) => {
      const mat = Abroad.progress(t);
      return {
        uid: t.id + '@taoci-helper',
        date: t.deadline,
        title: '申请截止：' + t.school + ' · ' + t.name,
        description: [
          '项目：' + t.name,
          Abroad.rankLine(t),
          mat.total ? '材料：已备齐 ' + mat.done + '/' + mat.total + (mat.missing.length ? '，还差 ' + mat.missing.join('、') : '') : null,
          t.applyUrl ? '网申：' + t.applyUrl : null,
          '截止时间以学校所在时区为准，建议至少提前一天提交。',
          '由套磁助手导出',
        ]
          .filter(Boolean)
          .join('\n'),
        url: t.applyUrl,
        modifiedAt: t.updatedAt,
      };
    });

    const name = single ? '申请截止-' + safeFileName(list[0].school) + '.ics' : '海外申请截止日期-' + todayStamp() + '.ics';
    download(name, Exporter.ics(events.concat(coming), '海外申请截止日期'), 'text/calendar');
    const what = [events.length ? events.length + ' 个截止日期' : '', coming.length ? coming.length + ' 个日程' : ''].filter(Boolean).join('和 ');
    toast('已导出 ' + what + '。打开下载的文件，或在日历应用里选「导入」；' + (events.length ? '截止日期提前 7 天和提前 1 天各提醒一次。' : '日程提前 1 天和提前 1 小时各提醒一次。'), 'note');
  }

  /** 把当前类型的列表导出成表格（CSV），Excel / WPS 可以直接打开。 */
  function exportTable(mode) {
    const list = Store.teachers(mode);
    const label = Store.MODES[mode].label;
    if (!list.length) {
      toast('「' + label + '」里还没有记录');
      return;
    }
    const day = (ts) => {
      const d = new Date(ts);
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    };
    let rows;
    if (kindOf(mode) === 'apply') {
      const SUBMIT = { confirmed: '已确认投递', marked: '已标记投递', none: '未投递' };
      // 材料进度拆成两列数字：写成“7/9”会被表格软件当成日期
      rows = [['学校', '英文名', '国家 / 地区', '申请项目', '档位', 'QS 排名', 'U.S. News 排名', '截止日期', '投递情况', '录取结果', '已备齐的材料', '材料总数', '还差的材料', '网申地址', '备注']];
      list.forEach((t) => {
        const uni = Abroad.byId(t.uniId);
        const mat = Abroad.progress(t);
        rows.push([
          t.school,
          uni ? uni.en : '',
          t.country,
          t.name,
          t.tier ? tierOf(t.tier).label : '',
          t.qs || '无',
          Abroad.isUS(t.country) ? t.usnews || '无' : '',
          t.deadline,
          SUBMIT[Abroad.submission(t, Store.emails(t.id)).state],
          Abroad.resultOf(t.result).label,
          mat.total ? mat.done : '',
          mat.total || '',
          mat.missing.join('、'),
          t.applyUrl,
          t.note,
        ]);
      });
    } else {
      rows = [['学校', '老师', '研究方向', '工作邮箱', '进展', '邮件状态', '我发出的邮件', '老师的来信', '最近一封邮件', '备注']];
      list.forEach((t) => {
        const st = Store.stats(t.id);
        rows.push([t.school, t.name, t.research, t.email, t.stage ? stageOf(t.stage).label : '', statusOf(st, t).text, st.me, st.teacher, st.last ? day(st.last.date) : '', t.note]);
      });
    }
    const name = '套磁助手-' + label + '-' + todayStamp() + '.csv';
    download(name, Exporter.csv(rows), 'text/csv');
    toast('已导出 ' + name + '，共 ' + list.length + ' 条');
  }

  /* ====================================================================
   * 示例数据
   * ==================================================================== */

  /* ====================================================================
   * 批量添加：从 Excel / 表格里复制几行，粘贴进来
   * ==================================================================== */

  const MAX_BATCH = 200;

  /** 把粘贴的文字拆成行和单元格。从表格复制的内容用 Tab 分隔；手打的可以用逗号。 */
  function parseRows(text) {
    return String(text || '')
      .split(/\r?\n/)
      .map((line) => (line.indexOf('\t') !== -1 ? line.split('\t') : line.split(/[,，]/)).map((c) => c.trim()))
      .filter((cells) => cells.some(Boolean));
  }

  /** 一行 → 一位老师：学校、姓名，后面带 @ 的是邮箱，其余依次是研究方向、备注。缺学校或姓名返回 null。 */
  function rowToTeacher(cells) {
    if (!cells[0] || !cells[1]) return null;
    const rest = cells.slice(2).filter(Boolean);
    const emails = [];
    rest.filter((c) => c.indexOf('@') !== -1).forEach((c) => Store.splitEmails(c).forEach((a) => EMAIL_RE.test(a) && emails.push(a)));
    const others = rest.filter((c) => c.indexOf('@') === -1);
    return { school: cells[0], name: cells[1], email: emails.join(', '), research: others[0] || '', note: others.slice(1).join('；') };
  }

  /** 一行 → 一份申请：学校、项目，后面像日期的是截止日期，其余当备注。学校在院校库里时，排名等信息自动带上。 */
  function rowToApply(cells) {
    if (!cells[0] || !cells[1]) return null;
    const rest = cells.slice(2).filter(Boolean);
    const dateCell = rest.find((c) => /^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?$/.test(c));
    const parts = dateCell ? dateCell.match(/\d+/g) : null;
    const typed = cells[0];
    const u = Abroad.findByName(typed) || Abroad.search(typed, 1).filter((x) => x.aliases.indexOf(typed.toLowerCase()) !== -1)[0];
    const base = u ? { uniId: u.id, school: u.zh, country: u.country, qs: u.qs, usnews: u.usnews, email: u.domain, applyUrl: u.apply } : { school: typed };
    return Object.assign(base, {
      name: cells[1],
      deadline: parts ? parts[0] + '-' + pad(parts[1]) + '-' + pad(parts[2]) : '',
      note: rest.filter((c) => c !== dateCell).join('；'),
      materials: Abroad.MATERIALS.map((label) => ({ label, done: false })),
    });
  }

  function openBatchImport() {
    const mode = ui.mode;
    const isApply = kindOf(mode) === 'apply';
    const unit = isApply ? ' 份申请' : ' 位老师';
    openDialog(
      '从表格批量添加 · ' + Store.MODES[mode].label,
      (close) => {
        const box = h('textarea', {
          class: 'list-editor is-table',
          spellcheck: false,
          autofocus: true,
          placeholder: isApply
            ? '斯坦福大学，MS in Computer Science，2026-12-15\nImperial College London，MSc Advanced Computing'
            : '清华大学，张三，zhangsan@tsinghua.edu.cn，计算机视觉\n浙江大学，李四，lisi@zju.edu.cn',
        });
        const status = h('div', { class: 'notice is-info', hidden: true });
        const submitBtn = h('button', { class: 'btn btn-primary', type: 'submit', disabled: true }, '添加');
        const key = (r) => (r.school + '\n' + r.name).toLowerCase();
        let ready = [];

        const analyse = () => {
          let rows = parseRows(box.value);
          // 第一行是表头（“学校 / 姓名 …”）就跳过。要整格都是表头用词才算，免得把 “University of X / MSc Program” 这种真数据当成表头
          const isHead = (cell, words) => words.test(String(cell || '').replace(/\s+/g, ''));
          if (
            rows.length &&
            isHead(rows[0][0], /^(学校|院校|高校|大学|学校名称|院校名称|school|university|college)$/i) &&
            isHead(rows[0][1], /^(姓名|老师|导师|教授|老师姓名|导师姓名|项目|专业|项目名称|申请项目|name|professor|program|programme|major)$/i)
          )
            rows = rows.slice(1);
          const existing = Store.teachers(mode);
          const seen = new Set(existing.map(key));
          const usedMail = new Set();
          if (!isApply) existing.forEach((t) => Store.splitEmails(t.email).forEach((a) => usedMail.add(a)));
          let bad = 0;
          let dup = 0;
          ready = [];
          rows.slice(0, MAX_BATCH).forEach((cells) => {
            const r = isApply ? rowToApply(cells) : rowToTeacher(cells);
            if (!r) {
              bad++;
              return;
            }
            const mails = isApply ? [] : Store.splitEmails(r.email);
            if (seen.has(key(r)) || mails.some((a) => usedMail.has(a))) {
              dup++;
              return;
            }
            seen.add(key(r));
            mails.forEach((a) => usedMail.add(a));
            ready.push(r);
          });

          const notes = ['可以添加 ' + ready.length + unit];
          if (isApply && ready.length) notes.push('其中 ' + ready.filter((r) => r.uniId).length + ' 所在院校库里找到了，排名会自动填好');
          if (dup) notes.push(dup + ' 行已经在列表里（或在这次粘贴里重复），会跳过');
          if (bad) notes.push(bad + ' 行缺少' + (isApply ? '学校或项目' : '学校或姓名') + '，会忽略');
          if (rows.length > MAX_BATCH) notes.push('一次最多 ' + MAX_BATCH + ' 行，多出来的请分批粘贴');
          status.textContent = notes.join('；') + '。';
          status.hidden = !rows.length;
          submitBtn.disabled = !ready.length;
          submitBtn.textContent = ready.length ? '添加 ' + ready.length + unit : '添加';
        };
        box.addEventListener('input', analyse);

        return h(
          'form',
          {
            onsubmit: (ev) => {
              ev.preventDefault();
              analyse();
              if (!ready.length) return;
              const added = Store.addTeachers(mode, ready);
              close();
              toast('已添加 ' + added.length + unit + '，可以逐个点开补充资料', 'note');
            },
          },
          h(
            'div',
            { class: 'dialog-body' },
            field(
              '每行一条',
              box,
              isApply
                ? '按「学校、申请项目、截止日期、备注」的顺序，后两项可以不写。在 Excel / WPS 里选中这几列复制，直接粘贴到这里；手打的话用逗号隔开。'
                : '按「学校、姓名、邮箱、研究方向、备注」的顺序，后三项可以不写。在 Excel / WPS 里选中这几列复制，直接粘贴到这里；手打的话用逗号隔开。'
            ),
            status
          ),
          h('div', { class: 'dialog-foot' }, h('button', { class: 'btn', type: 'button', onclick: close }, '取消'), submitBtn)
        );
      },
      true
    );
  }

  /** 添加表单左下角的入口：关掉当前表单，换成批量添加。 */
  const batchLink = (close) =>
    h(
      'button',
      {
        class: 'btn-link',
        type: 'button',
        style: 'margin-right:auto',
        onclick: () => {
          close();
          openBatchImport();
        },
      },
      '从表格批量添加'
    );

  function loadSample() {
    if (Store.sampleCount()) return;
    const n = Store.addSample(Sample.build(Date.now()));
    toast('已载入 ' + n + ' 条示例数据，随便点点看。不需要了可以在首页或设置里一键清除。', 'note');
  }

  function askClearSample() {
    const n = Store.sampleCount();
    if (!n) return;
    confirmDialog({
      title: '清除示例数据？',
      message: '会删除带「示例」标记的 ' + n + ' 条记录和它们的邮件。你自己添加的记录不受影响。',
      confirmLabel: '清除',
      onConfirm: () => {
        Store.clearSample();
        toast('示例数据已清除');
      },
    });
  }

  /* ---------- 手动记录一封邮件（不使用 Gmail 时） ---------- */

  function openManualForm(t) {
    openDialog('手动记录一封邮件', (close) => {
      const subject = h('input', { type: 'text', required: true, maxLength: 300, placeholder: '邮件标题', autofocus: true });
      const fromTeacher = h('input', { type: 'radio', name: 'dir', value: 'teacher' });
      const fromMe = h('input', { type: 'radio', name: 'dir', value: 'me', checked: true });
      const when = h('input', { type: 'datetime-local', required: true, value: toLocalInput(Date.now()) });
      const link = h('input', { type: 'url', maxLength: 1000, placeholder: 'https://…' });

      return h(
        'form',
        {
          onsubmit: (ev) => {
            ev.preventDefault();
            const date = new Date(when.value).getTime();
            if (!subject.value.trim() || !Number.isFinite(date)) return;
            Store.addManualEmail(t.id, {
              subject: subject.value.trim(),
              dir: fromTeacher.checked ? 'teacher' : 'me',
              date,
              link: link.value.trim(),
            });
            close();
            toast('已记录');
          },
        },
        h(
          'div',
          { class: 'dialog-body' },
          field('邮件标题', subject),
          h(
            'div',
            { class: 'field' },
            h('span', { class: 'field-label' }, '谁发的'),
            h('div', { class: 'radio-row' }, h('label', null, fromMe, '我发出的'), h('label', null, fromTeacher, wordsFor(t.mode).manualFrom))
          ),
          field('时间', when),
          field('邮件链接', link, '填了的话，点击这条记录会打开这个链接。', true)
        ),
        h('div', { class: 'dialog-foot' }, h('button', { class: 'btn', type: 'button', onclick: close }, '取消'), h('button', { class: 'btn btn-primary', type: 'submit' }, '记录'))
      );
    });
  }

  /* ====================================================================
   * Gmail：一键更新所有邮件；检查某一份申请的投递情况
   * ==================================================================== */

  const getClientId = () => Store.settings().clientId || CONFIG.googleClientId || '';

  /** 这条记录能不能从 Gmail 同步：填了邮箱，或者（海外申请）有英文校名可以搜。示例数据不同步。 */
  const canSync = (t) => !t.sample && (Store.splitEmails(t.email).length > 0 || (kindOf(t.mode) === 'apply' && !!Abroad.mailPhrase(t)));

  /** 同步一条记录，返回 { added, fromTeacher }。 */
  async function syncRecord(t, me) {
    // 垃圾箱里的邮件每次都重新确认，被移回收件箱后标记会消失
    const known = new Set(
      Store.emails(t.id)
        .filter((e) => e.source === 'gmail' && !e.spam)
        .map((e) => e.id)
    );
    const phrase = kindOf(t.mode) === 'apply' ? Abroad.mailPhrase(t) : '';
    const result = await Gmail.fetchTeacher(Store.splitEmails(t.email), known, me, phrase);
    return Store.applyGmail(t.id, result.ids, result.records, t.id === ui.teacherId);
  }

  /** 授权并取得当前 Gmail 账号。可能弹出 Google 授权窗口，必须紧跟在使用者点击之后调用。 */
  async function connectGmail(clientId) {
    await Gmail.ensureToken(clientId, Store.settings().gmailAddress);
    const profile = await Gmail.getProfile();
    const me = String(profile.emailAddress || '').toLowerCase();
    if (me && me !== Store.settings().gmailAddress) Store.setSettings({ gmailAddress: me });
    return me;
  }

  function updateSyncUI() {
    if (!shell) return;
    shell.syncBtn.disabled = ui.syncing || !!ui.checking;
    shell.syncBtn.classList.toggle('is-spinning', ui.syncing);
    shell.syncLabel.textContent = ui.syncing ? ui.progress || '连接中' : '更新邮件';

    const s = Store.settings();
    let info;
    if (!getClientId()) {
      info = ['尚未接入 Gmail ·', h('button', { class: 'btn-link', type: 'button', onclick: () => openSettings(false) }, '去接入')];
    } else if (!s.lastSyncAt) {
      info = '已配置 Gmail，点「更新邮件」开始同步';
    } else {
      info = h('span', { class: 'ellipsis', title: s.gmailAddress }, (s.gmailAddress ? s.gmailAddress + ' · ' : '') + '上次更新 ' + fmtAgo(s.lastSyncAt));
    }
    shell.foot.replaceChildren();
    append(shell.foot, info);
  }

  async function syncAll() {
    if (ui.syncing || ui.checking) return;
    const clientId = getClientId();
    if (!clientId) {
      openSettings(true);
      return;
    }
    const targets = Store.allTeachers().filter(canSync);
    if (!targets.length) {
      toast('先添加老师或申请并填写邮箱，才能同步邮件');
      return;
    }

    ui.syncing = true;
    ui.progress = '';
    updateSyncUI();

    let added = 0;
    let replies = 0;
    let failed = 0;
    let done = 0;

    try {
      const me = await connectGmail(clientId);

      ui.progress = '0/' + targets.length;
      updateSyncUI();

      await Gmail.pool(targets, 3, async (t) => {
        try {
          const merged = await syncRecord(t, me);
          added += merged.added;
          replies += merged.fromTeacher;
        } catch (err) {
          // 授权、网络、配置问题会影响所有记录，直接中止；其余只算这一条失败
          if (err && (err.kind === 'auth' || err.kind === 'network' || err.kind === 'config')) throw err;
          failed++;
          console.warn('[套磁助手] 同步失败：' + t.school + ' ' + t.name, err);
        }
        done++;
        ui.progress = done + '/' + targets.length;
        updateSyncUI();
      });

      Store.setSettings({ lastSyncAt: Date.now() });
      let msg = added ? '更新完成：新增 ' + added + ' 封邮件' + (replies ? '，其中老师 / 学校来信 ' + replies + ' 封' : '') : '更新完成，没有新邮件';
      if (failed) msg += '（' + failed + ' 条记录同步失败，可稍后再试）';
      toast(msg, failed ? 'error' : '');
    } catch (err) {
      console.warn('[套磁助手] 同步中止', err);
      toast((err && err.message) || '同步失败，请稍后再试', err && err.kind === 'cancelled' ? '' : 'error');
    } finally {
      ui.syncing = false;
      ui.progress = '';
      if (shell) render(false);
    }
  }

  /** 海外申请：只同步这一所学校，然后看有没有收到投递确认邮件。 */
  async function checkSubmission(t) {
    if (ui.syncing || ui.checking) return;
    if (t.sample) {
      toast('这是示例数据，不会连接 Gmail。添加你自己的申请后，就可以用「检查投递」了。', 'note');
      return;
    }
    const clientId = getClientId();
    if (!clientId) {
      openSettings(true);
      return;
    }
    if (!canSync(t)) {
      toast('先点「修改」填写学校的邮箱域名，才能从 Gmail 检查');
      return;
    }

    ui.checking = t.id;
    render(false);
    try {
      const me = await connectGmail(clientId);
      await syncRecord(t, me);
      const fresh = Store.teacher(t.id);
      if (!fresh) return;
      const sub = Abroad.submission(fresh, Store.emails(t.id));
      if (sub.state === 'confirmed') {
        toast('已确认投递：' + fmtDate(sub.email.date) + ' 收到「' + clip(sub.email.subject || '（无主题）', 40) + '」', 'note');
      } else {
        toast('没有找到投递确认邮件。可能是邮件还没到，或者发信的邮箱不在已填写的域名里；确认已经提交的话，可以手动标记。', 'note');
      }
    } catch (err) {
      console.warn('[套磁助手] 检查投递失败', err);
      toast((err && err.message) || '检查失败，请稍后再试', err && err.kind === 'cancelled' ? '' : 'error');
    } finally {
      ui.checking = null;
      if (shell) render(false);
    }
  }

  /* ====================================================================
   * 设置：Gmail 接入、邮件翻译、跟进提醒、数据（备份 / 表格 / 示例）
   * ==================================================================== */

  function openSettings(nudge) {
    openDialog(
      '设置',
      (close) => {
        const s = Store.settings();
        const isFile = location.protocol === 'file:';
        const usingSiteDefault = !s.clientId && !!CONFIG.googleClientId;

        const clientInput = h('input', {
          type: 'text',
          value: s.clientId,
          placeholder: usingSiteDefault ? '已使用本站默认配置，可留空' : 'xxxxxxxx.apps.googleusercontent.com',
          spellcheck: false,
          autocomplete: 'off',
          autofocus: !!nudge,
          oninput: () => clientInput.setCustomValidity(''),
        });

        const saveClient = (ev) => {
          ev.preventDefault();
          const value = clientInput.value.trim();
          if (value && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(value)) {
            clientInput.setCustomValidity('客户端 ID 应该以 .apps.googleusercontent.com 结尾');
            clientInput.reportValidity();
            return;
          }
          if (value !== s.clientId) {
            Gmail.signOut();
            Store.setSettings({ clientId: value, gmailAddress: '', lastSyncAt: 0 });
          }
          if (getClientId()) Gmail.loadGis().catch(() => {});
          close();
          toast(value ? '已保存，现在可以点「更新邮件」了' : '已清除客户端 ID');
        };

        const status = h('div', { class: 'status-line' });
        if (s.gmailAddress) {
          status.append(
            chip('已连接 ' + s.gmailAddress, 'is-good'),
            h(
              'button',
              {
                class: 'btn-link',
                type: 'button',
                onclick: () => {
                  Gmail.signOut();
                  Store.setSettings({ gmailAddress: '', lastSyncAt: 0 });
                  close();
                  toast('已断开 Gmail，本地已同步的记录仍然保留');
                },
              },
              '断开连接'
            )
          );
        } else {
          status.append(chip(getClientId() ? '已配置，尚未授权' : '尚未接入', ''));
        }

        const langSelect = h(
          'select',
          {
            onchange: () => {
              Store.setSettings({ translateTo: langSelect.value });
              toast('以后会翻译成' + Translate.targetLabel(langSelect.value));
            },
          },
          Translate.TARGETS.map((x) => h('option', { value: x.code, selected: x.code === s.translateTo }, x.label))
        );

        const followSelect = h(
          'select',
          {
            onchange: () => {
              const n = Number(followSelect.value);
              Store.setSettings({ followUpDays: n });
              toast(n ? '发信 ' + n + ' 天后还没回复，会提醒你跟进' : '已关闭跟进提醒');
            },
          },
          Store.FOLLOW_UP_DAYS.map((n) => h('option', { value: String(n), selected: n === s.followUpDays }, n ? n + ' 天' : '不提醒'))
        );
        const hasSample = Store.sampleCount() > 0;

        // 外观：点了立刻生效。弹窗本身不会跟着数据重画，所以按钮的选中状态在这里手动更新
        const pickRow = (label, options, current, onPick) => {
          const seg = h('div', { class: 'result-seg', role: 'group', 'aria-label': label });
          const paint = (value) =>
            seg.replaceChildren(
              ...options.map((o) =>
                h(
                  'button',
                  {
                    class: 'result-btn' + (o.key === value ? ' is-on' : ''),
                    type: 'button',
                    'aria-pressed': o.key === value ? 'true' : 'false',
                    onclick: () => {
                      onPick(o.key);
                      paint(o.key);
                      const on = seg.querySelector('.is-on');
                      if (on) on.focus();
                    },
                  },
                  o.label
                )
              )
            );
          paint(current);
          return h('div', { class: 'field' }, h('span', { class: 'field-label' }, label), seg);
        };
        const themeRow = pickRow(
          '颜色',
          [
            { key: 'auto', label: '跟随系统' },
            { key: 'light', label: '浅色' },
            { key: 'dark', label: '深色' },
          ],
          s.theme,
          (key) => Store.setSettings({ theme: key })
        );
        const glassRow = pickRow(
          '玻璃效果',
          [
            { key: 'on', label: '标准' },
            { key: 'off', label: '减弱' },
          ],
          s.glass,
          (key) => Store.setSettings({ glass: key })
        );

        const fileInput = h('input', {
          type: 'file',
          accept: 'application/json,.json',
          hidden: true,
          onchange: () => {
            const file = fileInput.files && fileInput.files[0];
            if (!file) return;
            file.text().then((text) => {
              confirmDialog({
                title: '用备份覆盖当前数据？',
                message: '导入后，当前浏览器里的老师、申请和邮件记录会被备份文件里的内容整体替换。',
                confirmLabel: '导入并覆盖',
                danger: true,
                onConfirm: () => {
                  try {
                    const n = Store.importJSON(text);
                    close();
                    toast('已导入 ' + n + ' 条记录');
                  } catch (err) {
                    toast('导入失败：' + err.message, 'error');
                  }
                },
              });
            });
            fileInput.value = '';
          },
        });

        return h(
          'div',
          { class: 'dialog-body' },
          h(
            'form',
            { class: 'set-section', onsubmit: saveClient },
            h('h3', null, '接入 Gmail'),
            nudge ? h('div', { class: 'notice', style: 'margin-top:0' }, '更新邮件前需要先完成一次接入，之后每次只用点一下按钮。') : null,
            h('p', null, '套磁助手只申请只读权限，平时只读取往来邮件的标题、发件人与时间；点「译」时才读取那一封的正文。数据只保存在这个浏览器里，不经过任何服务器。'),
            status,
            isFile ? h('div', { class: 'notice', style: 'margin-top:0' }, '你现在是直接双击文件打开的。Google 登录要求网页有网址，请通过 http://localhost 或线上地址访问后再接入 Gmail。') : null,
            field('Google OAuth 客户端 ID', clientInput),
            h(
              'details',
              { open: !!nudge && !getClientId() },
              h('summary', null, '怎么获取客户端 ID？（免费，约 5 分钟）'),
              h(
                'ol',
                null,
                h('li', null, '打开 Google Cloud Console，新建一个项目。'),
                h('li', null, '在「API 和服务 → 库」里搜索并启用 Gmail API。'),
                h('li', null, '打开「Google Auth Platform」点“开始”，按向导完成配置，受众群体选“外部”。'),
                h('li', null, '在「受众群体」页面底部，把你自己的 Gmail 地址加为“测试用户”。'),
                h('li', null, '在「客户端」页面创建客户端：类型选“Web 应用”，在“已获授权的 JavaScript 来源”里填 ', h('code', null, isFile ? 'http://localhost:8000' : location.origin), '。'),
                h('li', null, '把生成的客户端 ID 粘贴到上面，保存。客户端密钥用不到，不要填。')
              ),
              h('p', { style: 'margin-top:8px' }, '更详细的图文步骤见项目的 README。')
            ),
            h('div', { class: 'set-row' }, h('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, '保存'))
          ),
          h(
            'div',
            { class: 'set-section' },
            h('h3', null, '邮件翻译'),
            h('p', null, '每封邮件右侧都有一个「译」按钮。翻译由浏览器在本机完成（需要电脑版 Chrome 138 或更高版本），邮件内容不会发给任何服务器；浏览器不支持时，可以一键交给 Google 翻译。'),
            field('翻译成', langSelect)
          ),
          h(
            'div',
            { class: 'set-section' },
            h('h3', null, '跟进提醒'),
            h('p', null, '给老师发信后迟迟没有回复时，列表和首页会提醒你「该跟进了」，详情页里可以直接打开跟进信模板。老师已经明确答复（确定接收 / 没有名额）的不再提醒。'),
            field('发信后多久没回复算该跟进', followSelect)
          ),
          h(
            'div',
            { class: 'set-section' },
            h('h3', null, '外观'),
            themeRow,
            glassRow,
            h('p', null, '界面是半透明的「液态玻璃」风格。觉得文字不够清楚，或者旧电脑滚动起来发卡，可以把玻璃效果调成「减弱」：面板会变成不透明的。')
          ),
          h(
            'div',
            { class: 'set-section' },
            h('h3', null, '装到手机上'),
            isInstalled()
              ? h('p', null, '你现在用的就是装好的应用。数据保存在这台设备上，和电脑浏览器里的数据互不相通，要搬数据请用下面的「导出备份」和「导入备份」。')
              : h(
                  'p',
                  null,
                  '套磁助手可以装成应用：从桌面图标打开、全屏显示、没有网络也能查看和修改记录。安卓手机用 Chrome 打开这个网址，点右上角菜单里的「添加到主屏幕」或「安装应用」即可。手机和电脑上的数据互不相通，要搬数据请用下面的「导出备份」和「导入备份」。'
                ),
            installEvent
              ? h(
                  'div',
                  { class: 'set-row' },
                  h(
                    'button',
                    {
                      class: 'btn btn-sm btn-primary',
                      type: 'button',
                      onclick: () => {
                        close();
                        installApp();
                      },
                    },
                    icon('download'),
                    '安装到这台设备'
                  )
                )
              : null
          ),
          h(
            'div',
            { class: 'set-section' },
            h('h3', null, '数据'),
            h(
              'p',
              null,
              '数据存在浏览器本地，清除浏览数据或换电脑会丢失，建议定期导出一份备份（超过 30 天没备份，首页会提醒）。' +
                (s.lastBackupAt ? '上次备份：' + fmtDate(s.lastBackupAt) + '。' : '') +
                '表格（CSV）可以用 Excel 或 WPS 打开，方便整理和分享。'
            ),
            h(
              'div',
              { class: 'set-row' },
              h('button', { class: 'btn btn-sm', type: 'button', onclick: exportBackup }, '导出备份'),
              h('button', { class: 'btn btn-sm', type: 'button', onclick: () => fileInput.click() }, '导入备份'),
              h('button', { class: 'btn btn-sm', type: 'button', onclick: () => exportTable(ui.mode) }, '导出「' + Store.MODES[ui.mode].label + '」表格'),
              h(
                'button',
                {
                  class: 'btn btn-sm',
                  type: 'button',
                  onclick: () => {
                    close();
                    openBatchImport();
                  },
                },
                '从表格批量添加'
              ),
              h(
                'button',
                {
                  class: 'btn btn-sm',
                  type: 'button',
                  onclick: () => {
                    close();
                    if (hasSample) askClearSample();
                    else loadSample();
                  },
                },
                hasSample ? '清除示例数据' : '载入示例数据'
              ),
              fileInput
            )
          )
        );
      },
      true
    );
  }

  function exportBackup() {
    const name = '套磁助手备份-' + todayStamp() + '.json';
    Store.setSettings({ lastBackupAt: Date.now() }); // 先记下时间，这样备份文件里也带着它
    download(name, Store.exportJSON(), 'application/json');
    toast('已导出 ' + name + '，请把它存到一个不会丢的地方');
  }

  /* ====================================================================
   * 外观与快捷键
   * ==================================================================== */

  /** 把设置里的外观写到 <html> 上，样式表按这两个属性切换颜色和玻璃效果。 */
  function applyLook() {
    const s = Store.settings();
    const root = document.documentElement;
    if (s.theme === 'light' || s.theme === 'dark') root.dataset.theme = s.theme;
    else delete root.dataset.theme;
    if (s.glass === 'off') root.dataset.glass = 'off';
    else delete root.dataset.glass;
    // 手机状态栏的颜色：跟随系统时浅色 / 深色各用各的，固定了外观就两个都用同一种
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
      const dark = s.theme === 'dark' || (s.theme !== 'light' && /dark/.test(m.media));
      m.content = dark ? '#101c1f' : '#d8ebe8';
    });
  }

  /* ====================================================================
   * 装成应用（PWA）：手机上像普通 App 一样从桌面打开，没有网络也能用
   * ==================================================================== */

  const isInstalled = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  let installEvent = null; // 浏览器认为“可以安装”时给的事件，留着等使用者点「安装」

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // 不让浏览器自己弹横幅，由页面上的「安装成应用」来触发
    installEvent = e;
    if (!ui.mode) renderLanding();
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    if (!ui.mode) renderLanding();
    toast('已安装。以后可以直接从桌面图标打开套磁助手。', 'note');
  });

  function installApp() {
    if (!installEvent) return;
    const ev = installEvent;
    installEvent = null;
    ev.prompt();
    if (ev.userChoice && ev.userChoice.then) ev.userChoice.then(() => !ui.mode && renderLanding());
  }

  // 离线缓存（sw.js）。只有 https 或 localhost 才能用；双击文件打开时没有这个功能
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  /**
   * 快捷键（只在列表页、没有弹窗、没在输入文字时生效）：
   *   /    开始搜索
   *   N    添加一条记录
   *   Esc  在搜索框里按：清空搜索
   */
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (!shell || !ui.mode || document.querySelector('dialog[open]')) return;
    const el = document.activeElement;

    if (e.key === 'Escape' && el === shell.search) {
      if (shell.search.value) {
        shell.search.value = '';
        ui.search = '';
        updateSidebar();
      } else {
        shell.search.blur();
      }
      return;
    }
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;

    if (e.key === '/') {
      if (shell.search.offsetParent === null) return; // 窄屏看详情时列表是收起的
      e.preventDefault();
      shell.search.focus();
      shell.search.select();
    } else if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      openForm(null);
    }
  });

  /* ====================================================================
   * 启动
   * ==================================================================== */

  applyLook();
  Store.subscribe(() => {
    applyLook();
    render(false);
  });
  window.addEventListener('hashchange', onRoute);
  onRoute();

  // 已配置过的话提前加载 Google 登录脚本，这样点「更新邮件」时能立刻弹出授权窗口
  if (getClientId() && location.protocol !== 'file:') Gmail.loadGis().catch(() => {});
})();
