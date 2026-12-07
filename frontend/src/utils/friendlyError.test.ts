import { describe, expect, it } from 'vitest'

import { humanizeUserError } from './friendlyError'

describe('humanizeUserError', () => {
  it('翻译内部计费与定价未就绪错误并提供操作建议', () => {
    expect(humanizeUserError('平台模型调用未进入可信计费作用域')).toEqual({
      message: '模型计费服务尚未就绪，本次请求未发送。',
      nextAction: '请联系管理员确认费率目录与计费开关配置。',
    })
    expect(humanizeUserError('商业计量已启用，但模型请求未进入可信计费作用域')).toEqual({
      message: '模型计费服务尚未就绪，本次请求未发送。',
      nextAction: '请联系管理员确认费率目录与计费开关配置。',
    })
    expect(humanizeUserError('该模型的供应商路由或结算价格尚未确认，禁止平台计费')).toEqual({
      message: '当前模型的计费价格尚未生效，暂时无法发起调用。',
      nextAction: '请联系管理员在费率目录中审批并启用最新费率。',
    })
  })

  it('翻译余额、限流、截断、网络及超时错误，并优先保留已有 nextAction', () => {
    expect(humanizeUserError('insufficient_credits')).toMatchObject({
      message: '当前账户可用积分不足，未能完成本次请求。',
    })
    expect(humanizeUserError('HTTP 429 Too Many Requests')).toMatchObject({
      message: '当前请求较集中，已触发限流保护。',
    })
    expect(humanizeUserError('finish_reason=length')).toMatchObject({
      message: '本次回复内容过长，生成被提前截断。',
    })
    expect(humanizeUserError('Network Error')).toMatchObject({
      message: '网络连接暂时中断，未能收到服务端响应。',
    })
    expect(humanizeUserError('timeout of 30000ms exceeded', '自定义建议')).toEqual({
      message: '本次处理耗时较长，连接已超时。',
      nextAction: '自定义建议',
    })
  })

  it('已经是清晰中文提示时原样透传', () => {
    expect(humanizeUserError('请先选择目标代码文件', '点击左侧文件树选择文件')).toEqual({
      message: '请先选择目标代码文件',
      nextAction: '点击左侧文件树选择文件',
    })
  })
})
