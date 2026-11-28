import { post } from '@/api/http'

export interface WechatBindQr {
  token: string
  qr_content: string
  qr_image_url: string
  expires_at: number
  provider: string
}

export function createWechatBindQr(provider = 'wecom_webhook'): Promise<WechatBindQr> {
  return post<WechatBindQr>('/admin/autoloop/wechat/bind-qr', { provider })
}
