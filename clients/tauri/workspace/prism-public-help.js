/* Published by scripts/sync_public_help.py. The source catalog contains only public instructions. */
(() => {
  'use strict'
  const catalog = {
  "source": "棱镜公开使用指南",
  "suggestions": {
    "login": [
      "login",
      "password",
      "register"
    ],
    "register": [
      "register",
      "captcha",
      "invite"
    ]
  },
  "fallback": "公开指南里还没有这个问题的答案。你可以问我怎样登录、怎样注册，或如何处理密码和验证码问题。",
  "topics": [
    {
      "id": "login",
      "title": "如何登录？",
      "aliases": [
        "如何登录棱镜",
        "如何登录Prism",
        "怎么登录",
        "怎样登录",
        "我该怎么登录",
        "我怎么登录",
        "我要怎么登录",
        "在哪里登录",
        "怎么进入工作台",
        "登录",
        "如何登录账号",
        "如何登录账户",
        "如何在本机登录",
        "怎么登录客户端",
        "没登录怎么登录",
        "how do i log in",
        "how to log in",
        "sign in",
        "如何登录棱镜平台",
        "怎么登录棱镜",
        "我如何登录",
        "第一次怎么登录",
        "我想登录",
        "能教我怎么登录吗",
        "怎么登入Prism",
        "login",
        "log in"
      ],
      "answer": {
        "web": "在登录页填写注册时的账号和密码，选择「进入棱镜」。没有账号可以先注册。",
        "mac": "在 Prism 登录页填写已注册的用户名和密码，选择「登录」。可直接在这台 Mac 使用，已有网站账号也可登录。"
      },
      "action": "login"
    },
    {
      "id": "register",
      "title": "没有账号，如何注册？",
      "aliases": [
        "注册",
        "如何注册",
        "怎么注册",
        "怎样注册",
        "如何注册账号",
        "怎么注册帐号",
        "在哪注册",
        "如何创建账号",
        "新用户怎么注册",
        "没有账号怎么办",
        "没有账号怎么登录",
        "怎么开通账号",
        "how do i register",
        "sign up"
      ],
      "answer": {
        "web": "在登录页选择「注册」，填写账号、密码、确认密码和图片验证码。页面要求内测码时也要填写。注册成功后用新账号登录。",
        "mac": "在登录页选择「注册账户」，填写用户名、密码、确认密码和图片验证码。若表单显示内测码，请一并填写。选择「创建账户」，成功后登录。"
      },
      "action": "register"
    },
    {
      "id": "password",
      "title": "忘记密码怎么办？",
      "aliases": [
        "密码忘了",
        "忘记密码",
        "忘记登录密码怎么办",
        "密码忘记了怎么办",
        "怎么找回密码",
        "如何重置密码",
        "forgot password",
        "forgot my password"
      ],
      "answer": {
        "all": "请联系平台管理员核验账号并申请重置密码。收到新的登录凭据后回到登录页，在密码框中输入。请勿把密码发到对话里。"
      },
      "action": null
    },
    {
      "id": "captcha",
      "title": "验证码看不清怎么办？",
      "aliases": [
        "验证码",
        "验证码看不清",
        "图片验证码怎么看",
        "验证码加载失败",
        "注册验证码不显示",
        "如何刷新验证码",
        "验证码错误怎么办",
        "验证码怎么填",
        "验证码在哪里"
      ],
      "answer": {
        "web": "在注册表单的验证码图片旁选择刷新，按新图片重新填写。图片加载失败时，可以检查网络后重试。",
        "mac": "在注册表单选择「更换验证码」，等待新图片显示后重新填写。注册需要联网。"
      },
      "action": null
    },
    {
      "id": "invite",
      "title": "注册需要内测码吗？",
      "aliases": [
        "内测码",
        "邀请码",
        "没有内测码怎么办",
        "内测码怎么获取",
        "如何获得邀请码",
        "注册需要邀请码吗",
        "内测码填在哪里",
        "注册码从哪里来"
      ],
      "answer": {
        "all": "如果注册表单显示「内测码」，请向平台管理员索取有效的内测码并填写。表单没有这一项时，直接完成其余必填内容即可。"
      },
      "action": null
    },
    {
      "id": "failed",
      "title": "为什么登录失败？",
      "aliases": [
        "为什么登录不了",
        "登录不了怎么办",
        "无法登录",
        "登录失败",
        "登录失败怎么办",
        "密码正确但登录失败",
        "登不上怎么办",
        "登录不上",
        "账号或密码错误怎么办"
      ],
      "answer": {
        "web": "先核对用户名和密码，再查看登录表单的错误提示。出现冷却时间时，请等倒计时结束再尝试；若提示账号停用，联系平台管理员核实。",
        "mac": "先核对用户名和密码，再看表单中的提示。若提示请求过于频繁，请稍后重试；若提示账号停用，请联系平台管理员。"
      },
      "action": null
    },
    {
      "id": "expired",
      "title": "登录状态失效怎么办？",
      "aliases": [
        "登录状态已失效",
        "会话过期",
        "登录过期怎么办",
        "登录状态失效",
        "提示重新登录怎么办"
      ],
      "answer": {
        "all": "回到登录页，用自己的账号和密码重新登录。若重新登录后仍无权打开某个页面，请让管理员核对你的账号权限。"
      },
      "action": "login"
    },
    {
      "id": "offline",
      "title": "离线能使用登录帮助吗？",
      "aliases": [
        "离线帮助",
        "离线怎么查帮助",
        "断网能用帮助吗",
        "登录是否需要联网",
        "没有网络可以登录吗"
      ],
      "answer": {
        "all": "已经打开的公开帮助可以直接查询；注册或登录账号需要连接棱镜服务。"
      },
      "action": null
    },
    {
      "id": "guest",
      "title": "未登录能问什么？",
      "aliases": [
        "你能帮我做什么",
        "你能做什么",
        "未登录可以做什么",
        "访客可以问什么",
        "可以问什么问题",
        "登录前能问什么",
        "帮助",
        "使用帮助",
        "你好",
        "小菱你好"
      ],
      "answer": {
        "web": "我可以说明登录、注册、验证码和账号恢复流程。查看个人项目、企业资料或钱包，需要先登录并具备相应权限。",
        "mac": "我可以说明账号的登录、注册和恢复流程。你也可以手动选择本机文件夹查看源码；使用云端项目、企业资料或个人钱包时需要登录并具备相应权限。"
      },
      "action": null
    }
  ]
}
  const aliases = new Map()
  const topics = new Map()

  function normalize(text) {
    return text.normalize('NFKC').toLowerCase().trim()
      .replace(/[，,。.!！?？、：:\s]/gu, '')
      .replace(/登[陆陸入]/gu, '登录')
      .replace(/登錄/gu, '登录')
      .replace(/註冊/gu, '注册')
      .replace(/帳[號号]|[账帳]號|帐号/gu, '账号')
      .replace(/密碼/gu, '密码')
      .replace(/怎麼/gu, '怎么')
      .replace(/請問/gu, '请问')
  }

  for (const topic of catalog.topics) {
    topics.set(topic.id, topic)
    for (const alias of [topic.title, ...topic.aliases]) {
      const key = normalize(alias)
      if (aliases.has(key) && aliases.get(key) !== topic) throw new Error('公开指南问题存在歧义')
      aliases.set(key, topic)
    }
  }
  function suggestions(options) {
    const ids = options?.page === 'register' ? catalog.suggestions.register : catalog.suggestions.login
    return ids.map(id => ({id, title: topics.get(id).title}))
  }
  function lookup(text, options) {
    if (typeof text === 'string' && text.length <= 160) {
      const key = normalize(text)
      const plainQuestion = key.replace(/^(?:小菱)?(?:请问|请告诉我)?/u, '')
      const topic = aliases.get(key) ?? aliases.get(plainQuestion) ?? aliases.get(plainQuestion.replace(/[呢呀啊吗]$/u, ''))
      if (topic) {
        const surface = options?.surface === 'mac' ? 'mac' : 'web'
        return {matched:true, id:topic.id, title:topic.title, answer:topic.answer[surface] ?? topic.answer.all,
          action:topic.action, source:catalog.source}
      }
    }
    return {matched:false, id:null, title:'公开帮助', answer:catalog.fallback, action:null, source:catalog.source}
  }
  globalThis.PrismPublicHelp = Object.freeze({suggestions, lookup})
})()
