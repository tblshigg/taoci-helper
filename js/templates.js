/*
 * 套磁助手 · 套磁邮件模板（不碰界面）
 *
 * 三种信：首次联系 / 跟进 / 感谢回复，各有中文和英文两个版本。
 * 模板只是起点：已知的信息（老师姓名、研究方向、你的姓名学校专业）会自动填好，
 * 其余需要你自己写的地方用【】（英文用 []）标出来。
 *
 * 想改模板的措辞，直接改这个文件里的文字即可。
 */
(function () {
  'use strict';

  const KINDS = [
    { key: 'first', label: '首次联系' },
    { key: 'followup', label: '跟进' },
    { key: 'thanks', label: '感谢回复' },
  ];
  const LANGS = [
    { key: 'zh', label: '中文' },
    { key: 'en', label: 'English' },
  ];

  const zh = (value, placeholder) => (value ? value : '【' + placeholder + '】');
  const en = (value, placeholder) => (value ? value : '[' + placeholder + ']');
  const lines = (list) => list.filter((x) => x != null).join('\n');

  /** 回复用的标题：原标题前面加 Re:，已经有的不重复加。 */
  function reSubject(subject) {
    const s = String(subject || '').trim();
    if (!s) return '';
    return /^(re|回复|答复)\s*[:：]/i.test(s) ? s : 'Re: ' + s;
  }

  const zhDate = (ts) => {
    const d = new Date(ts);
    return d.getMonth() + 1 + ' 月 ' + d.getDate() + ' 日';
  };
  const enDate = (ts) => new Date(ts).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

  /* ---------- 中文 ---------- */

  function buildZh(kind, c) {
    const isPhd = c.mode === 'phd';
    const hello = (/(老师|教授|研究员)$/.test(c.name) ? c.name : c.name + '老师') + '：';
    const me = c.me || {};
    const myName = zh(me.name, '姓名');
    const mySchool = zh(me.school, isPhd ? '学校' : '本科院校');
    const myMajor = zh(me.major, '专业');
    const topic = isPhd ? '博士招生' : '推免生（保研）名额';
    const field = c.research ? '在' + c.research + '方向的工作' : '课题组的研究工作';

    if (kind === 'followup') {
      const when = c.lastMine ? zhDate(c.lastMine.date) : '【日期】';
      return {
        subject: (c.lastMine && reSubject(c.lastMine.subject)) || '再次咨询' + topic + '｜' + mySchool + ' ' + myName,
        body: lines([
          hello,
          '',
          '您好！我是' + mySchool + '的' + myName + '，' + when + '曾给您发过一封邮件，咨询' + topic + '的事宜。担心邮件被淹没，冒昧再次来信。',
          '',
          '【这段时间如果有新进展，写一句：比如排名确定了、论文投出去了、拿到了推免资格；没有就删掉这一行】',
          '',
          '我对您' + field + '依然非常感兴趣，简历和成绩单再次附上，方便您查看。',
          '',
          '如果名额已满或方向不合适，也恳请您告知，我会非常感激。',
          '',
          '祝您工作顺利！',
          '',
          myName,
        ]),
      };
    }

    if (kind === 'thanks') {
      return {
        subject: (c.lastTheirs && reSubject(c.lastTheirs.subject)) || '感谢您的回复｜' + mySchool + ' ' + myName,
        body: lines([
          hello,
          '',
          '您好！非常感谢您在百忙之中回复我的邮件。',
          '',
          '【针对老师的回复逐条回应：确认面试 / 交流的时间，补充老师要的材料，回答老师提出的问题】',
          '',
          '如果还需要其他材料，请您随时告诉我。再次感谢！',
          '',
          '祝您工作顺利！',
          '',
          myName,
        ]),
      };
    }

    // 首次联系
    const intro = isPhd
      ? '您好！我是' + mySchool + myMajor + '专业的【硕士 / 本科】生' + myName + '，想申请您【年份】年的博士研究生（【申请考核 / 硕博连读 / 直博】）。冒昧来信，是想咨询您今年是否还有招生名额。'
      : '您好！我是' + mySchool + myMajor + '专业【年级】的本科生' + myName + '，目前专业排名【x / xx】，预计可以获得推免资格。冒昧来信，是想咨询您课题组今年是否还有推免生的名额。';
    return {
      subject: (isPhd ? '博士申请咨询' : '保研自荐') + '｜' + mySchool + ' ' + myMajor + ' ' + myName,
      body: lines([
        hello,
        '',
        intro,
        '',
        '我一直关注您' + field + '，尤其是【读过的一篇论文或一个具体项目】。【用一两句话写你的理解，或者你最感兴趣的地方】',
        '',
        '我的相关经历：【挑最相关的一两项科研 / 竞赛 / 论文，各用一句话说明你做了什么、结果如何】',
        '',
        '随信附上我的简历和成绩单。如果方便，希望能有机会向您进一步介绍自己' + (isPhd ? '。' : '，或参加课题组的面试 / 夏令营。'),
        '',
        '感谢您在百忙之中阅读这封邮件，期待您的回复。',
        '',
        '祝您工作顺利！',
        '',
        myName,
        mySchool + ' ' + myMajor,
        '【手机】 / 【邮箱】',
      ]),
    };
  }

  /* ---------- English ---------- */

  function buildEn(kind, c) {
    const isPhd = c.mode === 'phd';
    const hello = (/^(prof|dr)\b/i.test(c.name) ? 'Dear ' + c.name : 'Dear Professor ' + c.name) + ',';
    const me = c.me || {};
    const myName = en(me.name, 'Your Name');
    const mySchool = en(me.school, 'Your University');
    const myMajor = en(me.major, 'Your Major');
    const role = isPhd ? 'PhD' : 'graduate';
    const field = c.research ? 'your work on ' + c.research : "your group's research";

    if (kind === 'followup') {
      const when = c.lastMine ? 'on ' + enDate(c.lastMine.date) : '[date]';
      return {
        subject: (c.lastMine && reSubject(c.lastMine.subject)) || 'Following up: prospective ' + role + ' student - ' + myName,
        body: lines([
          hello,
          '',
          'I wrote to you ' + when + ' about ' + role + ' openings in your group, and I wanted to follow up briefly in case my message was buried.',
          '',
          '[Any update since then: a new result, a submitted paper, a confirmed ranking. Delete this line if there is none.]',
          '',
          'I remain very interested in ' + field + ', and I have attached my CV and transcript again for convenience.',
          '',
          'If you are not taking students this year, I would be grateful to know that as well.',
          '',
          'Thank you for your time.',
          '',
          'Best regards,',
          myName,
        ]),
      };
    }

    if (kind === 'thanks') {
      return {
        subject: (c.lastTheirs && reSubject(c.lastTheirs.subject)) || 'Thank you - ' + myName,
        body: lines([
          hello,
          '',
          'Thank you very much for your reply.',
          '',
          '[Respond to each point: confirm the meeting time, send the materials requested, answer the questions asked.]',
          '',
          'Please let me know if there is anything else I should send.',
          '',
          'Best regards,',
          myName,
        ]),
      };
    }

    return {
      subject: 'Prospective ' + role + ' student - ' + myName + ', ' + mySchool,
      body: lines([
        hello,
        '',
        'My name is ' + myName + ', and I am a [final-year undergraduate / master\'s student] in ' + myMajor + ' at ' + mySchool + '. I am writing to ask whether you expect to take new ' + role + ' students for [term / year].',
        '',
        'I have been following ' + field + ', in particular [a specific paper or project]. [One or two sentences on what interests you about it and why.]',
        '',
        'My background: [your one or two most relevant projects - what you did and what came of it].',
        '',
        'My CV and transcript are attached. I would be grateful for the chance to talk about whether I might be a fit for your group.',
        '',
        'Thank you for your time.',
        '',
        'Best regards,',
        myName,
        mySchool + ', ' + myMajor,
        '[Email]',
      ]),
    };
  }

  /**
   * 生成一封信的标题和正文。
   * ctx：{ mode, name, research, me: { name, school, major }, lastMine: { subject, date }, lastTheirs: { subject } }
   *   name / research 是老师的姓名和研究方向；lastMine / lastTheirs 是我和老师各自最近的一封邮件（没有就是 null）。
   */
  function build(kind, lang, ctx) {
    return lang === 'en' ? buildEn(kind, ctx) : buildZh(kind, ctx);
  }

  /** 老师的名字里有汉字就默认用中文模板。 */
  const guessLang = (name) => (/[一-鿿]/.test(name || '') ? 'zh' : 'en');

  window.TaociTemplates = { KINDS, LANGS, build, guessLang };
})();
