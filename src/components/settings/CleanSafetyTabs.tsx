import { useState } from 'react';
import { useStore } from '../../state/store';
import type { CustomRule } from '../../types';
import { Icon } from '../Icons';
import { LiquidButton, LiquidSegmented, LiquidSwitch } from '../LiquidKit';
import type { SettingsFormBridge } from './shared';

export function ScanWhitelistTab({
  form,
  updateAndSave,
}: Pick<SettingsFormBridge, 'form' | 'updateAndSave'>) {
  const [wlInput, setWlInput] = useState('');

  const addWhitelist = () => {
    const v = wlInput.trim().replace(/^"|"$/g, '');
    if (!v || form.whitelist.some((x) => x.toLowerCase() === v.toLowerCase())) return;
    void updateAndSave('whitelist', [...form.whitelist, v]);
    setWlInput('');
  };

  return (
    <>
      <section className="ssec glass-sheet setting-group">
        <div className="sg-row">
          <div className="sg-copy">
            <b>默认删除方式</b>
            <span>彻底删除会立即释放空间且不可还原；移入回收站可在清空前随时找回</span>
          </div>
          <div style={{ width: 210, flexShrink: 0 }}>
            <LiquidSegmented
              height={32}
              fullWidth
              value={form.deleteMode}
              onChange={(m) => void updateAndSave('deleteMode', m)}
              options={[
                { value: 'permanent', label: '彻底删除' },
                { value: 'recycle', label: '移入回收站' },
              ]}
            />
          </div>
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>顺便找出超过 500 MB 的大文件</b>
            <span>快速发现遗忘的大安装包、压缩包与视频（仅展示，绝不自动勾选）</span>
          </div>
          <LiquidSwitch
            checked={form.scanBigFiles}
            onChange={(v) => void updateAndSave('scanBigFiles', v)}
            label="扫描大文件"
          />
        </div>
      </section>

      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <div>
            <h4>路径白名单</h4>
            <p className="desc">命中白名单的目录与文件永不被扫描或删除（支持 %APPDATA% 等环境变量）。</p>
          </div>
          <span className="ssec-meta">{form.whitelist.length} 条</span>
        </div>
        <div className="inline-row">
          <input
            className="finp sm"
            value={wlInput}
            onChange={(e) => setWlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addWhitelist();
            }}
            placeholder="输入完整目录路径，例如 D:\重要资料，回车添加"
          />
          <LiquidButton variant="glass" size="sm" onClick={addWhitelist}>
            添加
          </LiquidButton>
        </div>
        <div className="wl-list">
          {form.whitelist.length === 0 ? (
            <span className="muted-txt">暂无白名单路径</span>
          ) : (
            form.whitelist.map((w) => (
              <div className="wlitem" key={w}>
                <code>{w}</code>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() =>
                    void updateAndSave(
                      'whitelist',
                      form.whitelist.filter((x) => x !== w),
                    )
                  }
                >
                  移除
                </button>
              </div>
            ))
          )}
        </div>
      </section>
    </>
  );
}

export function CustomRulesTab({
  form,
  setForm,
  formRef,
  updateAndSave,
}: Pick<SettingsFormBridge, 'form' | 'setForm' | 'formRef' | 'updateAndSave'>) {
  const toast_ = useStore((s) => s.toast_);
  const [rName, setRName] = useState('');
  const [rPattern, setRPattern] = useState('');
  const [rCat, setRCat] = useState<'sys' | 'app'>('app');
  const [rRisk, setRRisk] = useState<'safe' | 'suggest' | 'caution'>('caution');
  const [rDays, setRDays] = useState('0');
  const [rContains, setRContains] = useState('');
  const [rWhy, setRWhy] = useState('');

  const addCustomRule = async () => {
    const name = rName.trim();
    const patterns = rPattern
      .split(/[;\n]+/)
      .map((s) => s.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);
    if (!name || patterns.length === 0) {
      toast_('请填写规则名称与至少一条路径模式');
      return;
    }
    const prevRules = formRef.current.customRules;
    const rule: CustomRule = {
      id: `custom_${Date.now()}`,
      name,
      cat: rCat,
      risk: rRisk,
      patterns,
      olderThanDays: Math.max(0, Number.parseInt(rDays, 10) || 0),
      nameContains: rContains.trim(),
      why: rWhy.trim(),
      enabled: true,
    };
    const ok = await updateAndSave('customRules', [...prevRules, rule]);
    if (!ok) {
      const reverted = { ...formRef.current, customRules: prevRules };
      formRef.current = reverted;
      setForm(reverted);
      return;
    }
    setRName('');
    setRPattern('');
    setRDays('0');
    setRContains('');
    setRWhy('');
    toast_('规则已自动保存，重新扫描即可生效');
  };

  return (
    <>
      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <div>
            <h4>添加自定义清理目录</h4>
            <p className="desc">
              补充常用软件的缓存路径；为防误删，需至少 4 级绝对路径且不允许指向盘符根目录或个人库根目录，默认不自动勾选。
            </p>
          </div>
        </div>
        <div className="rule-grid">
          <div className="rule-field">
            <label>规则名称</label>
            <input
              className="finp sm"
              value={rName}
              onChange={(e) => setRName(e.target.value)}
              placeholder="例如 某播放器缓存"
            />
          </div>
          <div className="rule-field">
            <label>所属分类</label>
            <select
              className="finp sm"
              value={rCat}
              onChange={(e) => setRCat(e.target.value as 'sys' | 'app')}
            >
              <option value="app">软件缓存</option>
              <option value="sys">系统垃圾</option>
            </select>
          </div>
          <div className="rule-field">
            <label>提醒等级</label>
            <select
              className="finp sm"
              value={rRisk === 'suggest' ? 'suggest' : 'caution'}
              onChange={(e) => setRRisk(e.target.value as 'suggest' | 'caution')}
            >
              <option value="caution">谨慎清理</option>
              <option value="suggest">建议清理</option>
            </select>
          </div>
        </div>
        <div className="field" style={{ marginTop: 10 }}>
          <label>文件夹路径（多条用分号或换行隔开）</label>
          <input
            className="finp sm"
            value={rPattern}
            onChange={(e) => setRPattern(e.target.value)}
            placeholder="例如 D:\Tools\MyApp\Cache（至少 4 级路径）"
          />
        </div>
        <div className="rule-grid" style={{ marginTop: 10 }}>
          <div className="rule-field">
            <label>仅清理几天前（0 表示不限）</label>
            <input
              className="finp sm"
              type="number"
              min={0}
              value={rDays}
              onChange={(e) => setRDays(e.target.value)}
              placeholder="0"
            />
          </div>
          <div className="rule-field">
            <label>文件名包含（可选）</label>
            <input
              className="finp sm"
              value={rContains}
              onChange={(e) => setRContains(e.target.value)}
              placeholder="例如 .log 或 .tmp"
            />
          </div>
          <div className="rule-field">
            <label>备注说明（可选）</label>
            <input
              className="finp sm"
              value={rWhy}
              onChange={(e) => setRWhy(e.target.value)}
              placeholder="例如 播放留下的临时缓冲"
            />
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <LiquidButton variant="primary" size="sm" onClick={() => void addCustomRule()}>
            <Icon name="plus" />
            添加并立即保存
          </LiquidButton>
        </div>
      </section>

      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <h4>已添加规则</h4>
          <span className="ssec-meta">{form.customRules.length} 条</span>
        </div>
        {form.customRules.length === 0 ? (
          <span className="muted-txt">暂未添加自定义规则，当前使用内置安全清理规则。</span>
        ) : (
          <div className="wl-list">
            {form.customRules.map((r) => (
              <div className="wlitem" key={r.id}>
                <div className="rule-meta">
                  <b>{r.name}</b>
                  <code>{r.patterns.join(' ; ')}</code>
                </div>
                <div className="row-btns">
                  <LiquidSwitch
                    checked={r.enabled}
                    onChange={(v) =>
                      void updateAndSave(
                        'customRules',
                        form.customRules.map((x) => (x.id === r.id ? { ...x, enabled: v } : x)),
                      )
                    }
                    label={r.name}
                  />
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() =>
                      void updateAndSave(
                        'customRules',
                        form.customRules.filter((x) => x.id !== r.id),
                      )
                    }
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

export function PrivacyTab({
  form,
  updateAndSave,
}: Pick<SettingsFormBridge, 'form' | 'updateAndSave'>) {
  return (
    <>
      <section className="ssec glass-sheet setting-group">
        <div className="sg-row">
          <div className="sg-copy">
            <b>隐藏电脑用户名</b>
            <span>向 AI 助手提问时，自动将路径里的 Windows 用户名替换为「用户」</span>
          </div>
          <LiquidSwitch
            checked={form.redactPaths}
            onChange={(v) => void updateAndSave('redactPaths', v)}
            label="隐藏电脑用户名"
          />
        </div>
      </section>

      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <div>
            <h4>底层安全红线</h4>
            <p className="desc">由 Rust 后端强制校验，无法被界面或 AI 绕过。</p>
          </div>
        </div>
        <div className="safety-grid">
          <div className="safety-card">
            <span className="safety-ico">
              <Icon name="shield" />
            </span>
            <b>铁律零崩溃底线</b>
            <p>
              默认以普通用户运行，硬封死 <code>C:\Windows</code>、内置系统组件与系统凭据目录，绝不导致蓝屏。
            </p>
          </div>
          <div className="safety-card">
            <span className="safety-ico">
              <Icon name="alert" />
            </span>
            <b>非系统数据选择权归你（红叹号警示）</b>
            <p>
              微信 / QQ 文字聊天库、手机整机备份、AI 项目记忆、本地大模型权重与游戏大包默认绝不勾选，并标红感叹号明示后果，经你二次确认后才清理。
            </p>
          </div>
          <div className="safety-card">
            <span className="safety-ico">
              <Icon name="check" />
            </span>
            <b>逐文件身份冻结校验</b>
            <p>
              删除前核验每个普通文件唯一身份，自动跳过快捷链接、OneDrive 同步盘与正在被占用的文件。
            </p>
          </div>
          <div className="safety-card">
            <span className="safety-ico">
              <Icon name="spark" />
            </span>
            <b>AI 只读顾问原则</b>
            <p>
              AI 没有任何写盘或删除权限，所有建议条目默认不勾选，最终清理决定权完全归你。
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
