/*
 * 套磁助手 · 示例数据
 *
 * 第一次打开时什么都没有，很难看出这个工具用起来是什么样子。
 * 首页的「载入示例数据」会加入下面这些虚构的记录，让三种申请类型的各种状态都能看到：
 * 已回复 / 等待回复 / 该跟进 / 未联系，未投递 / 已确认投递 / 可能有结果。
 *
 * 老师的姓名和邮箱都是虚构的（张三、李四、example.edu），学校只是借用名字。
 * 示例记录带有「示例」标记，不会连接 Gmail，可以在首页或设置里一键清除。
 */
(function () {
  'use strict';

  const DAY = 86400000;
  const pad = (n) => String(n).padStart(2, '0');

  function build(now) {
    const Abroad = window.TaociAbroad;
    const base = now || Date.now();
    // 几天前的某个时刻；固定成白天的时间，看起来像正常收发邮件
    const ago = (days, hour, minute) => {
      const d = new Date(base - days * DAY);
      d.setHours(hour, minute || 0, 0, 0);
      return d.getTime();
    };
    const later = (days, hour, minute) => ago(-days, hour, minute); // 几天后的某个时刻（日程用）
    const inDays = (days) => {
      const d = new Date(base + days * DAY);
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    };
    const me = (days, hour, subject, snippet) => ({ dir: 'me', date: ago(days, hour, 12), subject, snippet: snippet || '' });
    const them = (days, hour, subject, snippet) => ({ dir: 'teacher', date: ago(days, hour, 40), subject, snippet: snippet || '' });

    const materials = (doneCount) => Abroad.MATERIALS.map((label, i) => ({ label, done: i < doneCount }));

    /** 从院校库里取出学校，排名、邮箱域名和申请页面都跟着库走。 */
    const uni = (english, program, extra) => {
      const u = Abroad.findByName(english);
      const fields = u
        ? { uniId: u.id, school: u.zh, country: u.country, qs: u.qs, usnews: u.usnews, email: u.domain, applyUrl: u.apply }
        : { school: english };
      return Object.assign(fields, { name: program }, extra);
    };

    const selfIntro = '保研自荐｜示例大学 计算机 李同学';
    const phdIntro = 'Prospective PhD student - Li, Example University';

    return [
      /* ---------- 保研套磁 ---------- */
      {
        mode: 'baoyan',
        createdAt: ago(13, 9),
        fields: {
          school: '清华大学',
          name: '张三',
          email: 'zhangsan@example.edu.cn',
          research: '计算机视觉、多模态学习',
          note: '组里今年有 2 个推免名额；7 月有夏令营，记得报名',
          starred: true,
          stage: 'interested',
          stageAt: ago(10, 16),
          eventAt: later(4, 15),
          eventLabel: '线上交流',
        },
        emails: [
          me(12, 9, selfIntro, '张老师您好！我是示例大学计算机专业大三的本科生，目前专业排名 3 / 120，冒昧来信咨询您课题组今年是否还有推免生的名额……'),
          them(10, 15, '回复：' + selfIntro, '李同学你好，邮件和简历已收到。我们组今年有 2 个推免名额，欢迎报名 7 月的夏令营，届时会安排面试。'),
        ],
      },
      {
        mode: 'baoyan',
        createdAt: ago(10, 9),
        fields: {
          school: '浙江大学',
          name: '李四',
          email: 'lisi@example.edu.cn',
          research: '自然语言处理',
          note: '读过他们组去年的两篇论文，方向很对口',
        },
        emails: [me(9, 10, selfIntro, '李老师您好！我是示例大学计算机专业大三的本科生，一直关注您在自然语言处理方向的工作……')],
      },
      {
        mode: 'baoyan',
        createdAt: ago(3, 9),
        fields: {
          school: '上海交通大学',
          name: '王五',
          email: 'wangwu@example.edu.cn',
          research: '机器人与具身智能',
          note: '',
        },
        emails: [me(2, 20, selfIntro, '王老师您好！我是示例大学计算机专业大三的本科生，对您课题组在具身智能方向的研究很感兴趣……')],
      },
      {
        mode: 'baoyan',
        createdAt: ago(1, 9),
        fields: {
          school: '南京大学',
          name: '赵六',
          email: 'zhaoliu@example.edu.cn',
          research: '机器学习理论',
          note: '还没发邮件，先把简历改完',
        },
        emails: [],
      },

      /* ---------- 博士套磁 ---------- */
      {
        mode: 'phd',
        createdAt: ago(7, 9),
        fields: {
          school: '新加坡国立大学',
          name: 'Jane Doe',
          email: 'jane.doe@example.edu',
          research: 'Trustworthy machine learning',
          note: '月底前要交成绩单和一页研究计划',
          starred: true,
          unseen: 1,
        },
        emails: [
          me(6, 21, phdIntro, 'Dear Professor Doe, My name is Li, and I am a final-year master\'s student in Computer Science at Example University. I am writing to ask whether you expect to take new PhD students…'),
          them(4, 10, 'Re: ' + phdIntro, 'Thank you for your interest in my group. I do expect to take one or two PhD students next fall. Could you send me your transcript and a short research statement by the end of this month?'),
        ],
      },
      {
        mode: 'phd',
        createdAt: ago(16, 9),
        fields: {
          school: '北京大学',
          name: '孙七',
          email: 'sunqi@example.edu.cn',
          research: '计算生物学',
          note: '',
          stage: 'declined',
          stageAt: ago(13, 12),
        },
        emails: [
          me(15, 9, '博士申请咨询｜示例大学 计算机 李同学', '孙老师您好！我是示例大学计算机专业的硕士生，想申请您明年的博士研究生……'),
          them(13, 11, '回复：博士申请咨询｜示例大学 计算机 李同学', '同学你好，感谢关注。很遗憾，我今年的博士名额已经满了，建议你也联系一下组里的其他老师。'),
        ],
      },

      /* ---------- 海外申请 ---------- */
      {
        mode: 'abroad',
        createdAt: ago(20, 9),
        fields: uni('Stanford University', 'MS in Computer Science', {
          deadline: inDays(9),
          tier: 'reach',
          materials: materials(6),
          note: '需要 3 封推荐信；第三位推荐人还没提交',
          starred: true,
        }),
        emails: [],
      },
      {
        mode: 'abroad',
        createdAt: ago(18, 9),
        fields: uni('Imperial College London', 'MSc Advanced Computing', {
          deadline: inDays(30),
          tier: 'match',
          materials: materials(8),
          note: '面试时间是按伦敦时间通知的，已经换算成本地时间',
          eventAt: later(6, 20, 30),
          eventLabel: '面试',
        }),
        emails: [
          them(5, 14, 'Your application has been received', 'Thank you for applying to Imperial College London. We have received your application for MSc Advanced Computing and it is now being processed.'),
        ],
      },
      {
        mode: 'abroad',
        createdAt: ago(40, 9),
        fields: uni('University of Hong Kong', 'MSc in Computer Science', {
          deadline: inDays(-20),
          tier: 'match',
          materials: materials(8),
          note: '第一轮',
        }),
        emails: [
          them(31, 10, 'Application received - Taught Postgraduate Admissions', 'Thank you for your application. Your application for MSc in Computer Science has been successfully submitted.'),
          them(2, 16, 'Offer of admission - MSc in Computer Science', 'Congratulations! We are pleased to offer you admission to the MSc in Computer Science programme. Please log in to the application system to view your offer letter.'),
        ],
      },
      {
        mode: 'abroad',
        createdAt: ago(4, 9),
        fields: uni('Santa Clara University', 'MS in Computer Science and Engineering', {
          deadline: inDays(45),
          tier: 'safety',
          materials: materials(2),
          note: '保底',
        }),
        emails: [],
      },
    ];
  }

  window.TaociSample = { build };
})();
