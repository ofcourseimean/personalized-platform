import { useState } from 'react'
import type { ConfigScope } from '@yiyu/sync'
import './configHandoff.css'

const services = ['model', 'voice'] as const
const names = { model: '对话模型 · DeepSeek', voice: '语音 · ElevenLabs' }

export function useConfigScopes() {
  return useState<ConfigScope[]>(() => [...services])
}

export function ConfigScopes({ scopes, onChange, pairing = false }: {
  scopes: ConfigScope[]
  onChange(scopes: ConfigScope[]): void
  pairing?: boolean
}) {
  return (
    <div className="config-scope-picker" role="group" aria-label="申请沿用的服务">
      {pairing && <small>连接后申请沿用所选服务并跟随后续更新，需已有设备批准。</small>}
      {services.map(scope => (
        <label key={scope}>
          <input type="checkbox" checked={scopes.includes(scope)}
            onChange={event => onChange(services.filter(item => item === scope ? event.target.checked : scopes.includes(item)))}/>
          <span>{names[scope]}</span>
        </label>
      ))}
      {pairing && <small>{scopes.length ? '请只勾选原设备已配置的服务。权限和浏览器登录状态留在原设备。' : '仅配对，不申请服务配置。'}</small>}
    </div>
  )
}
