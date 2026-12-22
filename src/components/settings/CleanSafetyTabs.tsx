import { useState } from 'react';
import { useI18n } from '../../lib/i18n';
import { useStore } from '../../state/store';
import type { CustomRule } from '../../types';
import { Icon } from '../Icons';
import { LiquidButton, LiquidSegmented, LiquidSwitch } from '../LiquidKit';
import type { SettingsFormBridge } from './shared';

export function ScanWhitelistTab({
  form,
  updateAndSave,
}: Pick<SettingsFormBridge, 'form' | 'updateAndSave'>) {
  const { t } = useI18n();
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
            <b>{t('默认删除方式', 'Default Delete Mode')}</b>
            <span>
              {t(
                '彻底删除会立即释放空间且不可还原；移入回收站可在清空前随时找回',
                'Permanent delete frees space immediately; Recycle Bin lets you restore files before emptying',
              )}
            </span>
          </div>
          <div style={{ width: 224, flexShrink: 0 }}>
            <LiquidSegmented
              height={32}
              fullWidth
              value={form.deleteMode}
              onChange={(m) => void updateAndSave('deleteMode', m)}
              options={[
                { value: 'permanent', label: t('彻底删除', 'Permanent') },
                { value: 'recycle', label: t('移入回收站', 'Recycle Bin') },
              ]}
            />
          </div>
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>{t('顺便找出超过 500 MB 的大文件', 'Also scan for large files (>500 MB)')}</b>
            <span>
              {t(
                '快速发现遗忘的大安装包、压缩包与视频（仅展示，绝不自动勾选）',
                'Helps spot forgotten installers, archives, and videos (display only, never auto-checked)',
              )}
            </span>
          </div>
          <LiquidSwitch
            checked={form.scanBigFiles}
            onChange={(v) => void updateAndSave('scanBigFiles', v)}
            label={t('扫描大文件', 'Scan large files')}
          />
        </div>
      </section>

      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <div>
            <h4>{t('路径白名单', 'Path Whitelist')}</h4>
            <p className="desc">
              {t(
                '命中白名单的目录与文件永不被扫描或删除（支持 %APPDATA% 等环境变量）。',
                'Protected folders and files are always skipped by scans and cleanup (supports %APPDATA% variables).',
              )}
            </p>
          </div>
          <span className="ssec-meta">{t(`${form.whitelist.length} 条`, `${form.whitelist.length}`)}</span>
        </div>
        <div className="inline-row">
          <input
            className="finp sm"
            value={wlInput}
            onChange={(e) => setWlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addWhitelist();
            }}
            placeholder={t('输入完整目录路径，例如 D:\\重要资料，回车添加', 'Enter full path, e.g. D:\\Important, then press Enter')}
          />
          <LiquidButton variant="glass" size="sm" onClick={addWhitelist}>
            {t('添加', 'Add')}
          </LiquidButton>
        </div>
        <div className="wl-list">
          {form.whitelist.length === 0 ? (
            <span className="muted-txt">{t('暂无白名单路径', 'No whitelisted paths yet')}</span>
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
                  {t('移除', 'Remove')}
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
  const { t } = useI18n();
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
      toast_(t('请填写规则名称与至少一条路径模式', 'Enter a rule name and at least one path pattern'));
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
    toast_(t('规则已自动保存，重新扫描即可生效', 'Rule saved — rescan to apply'));
  };

  return (
    <>
      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <div>
            <h4>{t('添加自定义清理目录', 'Add Custom Cleanup Folder')}</h4>
            <p className="desc">
              {t(
                '补充常用软件的缓存路径；为防误删，需至少 4 级绝对路径且不允许指向盘符根目录或个人库根目录，默认不自动勾选。',
                'Add custom app cache paths (minimum 4 path segments; drive roots & personal library roots blocked; never auto-checked).',
              )}
            </p>
          </div>
        </div>
        <div className="rule-grid">
          <div className="rule-field">
            <label>{t('规则名称', 'Rule Name')}</label>
            <input
              className="finp sm"
              value={rName}
              onChange={(e) => setRName(e.target.value)}
              placeholder={t('例如 某播放器缓存', 'e.g. Media Player Cache')}
            />
          </div>
          <div className="rule-field">
            <label>{t('所属分类', 'Category')}</label>
            <select
              className="finp sm"
              value={rCat}
              onChange={(e) => setRCat(e.target.value as 'sys' | 'app')}
            >
              <option value="app">{t('软件缓存', 'App Caches')}</option>
              <option value="sys">{t('系统垃圾', 'System Junk')}</option>
            </select>
          </div>
          <div className="rule-field">
            <label>{t('提醒等级', 'Risk Level')}</label>
            <select
              className="finp sm"
              value={rRisk === 'suggest' ? 'suggest' : 'caution'}
              onChange={(e) => setRRisk(e.target.value as 'suggest' | 'caution')}
            >
              <option value="caution">{t('谨慎清理', 'Caution')}</option>
              <option value="suggest">{t('建议清理', 'Suggested')}</option>
            </select>
          </div>
        </div>
        <div className="field" style={{ marginTop: 10 }}>
          <label>{t('文件夹路径（多条用分号或换行隔开）', 'Folder path(s) (separate with ; or newline)')}</label>
          <input
            className="finp sm"
            value={rPattern}
            onChange={(e) => setRPattern(e.target.value)}
            placeholder={t('例如 D:\\Tools\\MyApp\\Cache（至少 4 级路径）', 'e.g. D:\\Tools\\MyApp\\Cache (min 4 segments)')}
          />
        </div>
        <div className="rule-grid" style={{ marginTop: 10 }}>
          <div className="rule-field">
            <label>{t('仅清理几天前（0 表示不限）', 'Older than days (0 = all)')}</label>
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
            <label>{t('文件名包含（可选）', 'Filename contains (optional)')}</label>
            <input
              className="finp sm"
              value={rContains}
              onChange={(e) => setRContains(e.target.value)}
              placeholder={t('例如 .log 或 .tmp', 'e.g. .log or .tmp')}
            />
          </div>
          <div className="rule-field">
            <label>{t('备注说明（可选）', 'Note (optional)')}</label>
            <input
              className="finp sm"
              value={rWhy}
              onChange={(e) => setRWhy(e.target.value)}
              placeholder={t('例如 播放留下的临时缓冲', 'e.g. Temporary playback buffer')}
            />
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <LiquidButton variant="primary" size="sm" onClick={() => void addCustomRule()}>
            <Icon name="plus" />
            {t('添加并立即保存', 'Add & Save Rule')}
          </LiquidButton>
        </div>
      </section>

      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <h4>{t('已添加规则', 'Saved Rules')}</h4>
          <span className="ssec-meta">{t(`${form.customRules.length} 条`, `${form.customRules.length}`)}</span>
        </div>
        {form.customRules.length === 0 ? (
          <span className="muted-txt">
            {t('暂未添加自定义规则，当前使用内置安全清理规则。', 'No custom rules added yet — built-in safe rules are active.')}
          </span>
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
                    {t('删除', 'Delete')}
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
  const { t } = useI18n();
  return (
    <>
      <section className="ssec glass-sheet setting-group">
        <div className="sg-row">
          <div className="sg-copy">
            <b>{t('隐藏电脑用户名', 'Redact Windows Username')}</b>
            <span>
              {t(
                '向 AI 助手提问时，自动将路径里的 Windows 用户名替换为「用户」',
                'Replaces your Windows username in file paths with a placeholder when consulting AI',
              )}
            </span>
          </div>
          <LiquidSwitch
            checked={form.redactPaths}
            onChange={(v) => void updateAndSave('redactPaths', v)}
            label={t('隐藏电脑用户名', 'Redact Windows Username')}
          />
        </div>
      </section>

      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <div>
            <h4>{t('底层安全红线', 'Engine-Level Safety Redlines')}</h4>
            <p className="desc">
              {t('由 Rust 后端强制校验，无法被界面或 AI 绕过。', 'Hard-enforced in the Rust engine — cannot be bypassed by UI or AI.')}
            </p>
          </div>
        </div>
        <div className="safety-grid">
          <div className="safety-card">
            <span className="safety-ico">
              <Icon name="shield" />
            </span>
            <b>{t('铁律零崩溃底线', 'Zero-Crash OS Lock')}</b>
            <p>
              {t(
                '默认以普通用户运行，硬封死 C:\\Windows、内置系统组件与系统凭据目录，绝不导致蓝屏。',
                'Runs without admin by default and hard-blocks C:\\Windows, OS components, and credential vaults.',
              )}
            </p>
          </div>
          <div className="safety-card">
            <span className="safety-ico">
              <Icon name="alert" />
            </span>
            <b>{t('非系统数据选择权归你（红叹号警示）', 'Your Choice, Red ! Warnings')}</b>
            <p>
              {t(
                '微信 / QQ 文字聊天库、手机整机备份、AI 项目记忆、本地大模型权重与游戏大包默认绝不勾选，并标红感叹号明示后果，经你二次确认后才清理。',
                'Chat DBs, phone backups, AI histories, LLM weights, and game packages are never auto-checked and always require explicit confirmation.',
              )}
            </p>
          </div>
          <div className="safety-card">
            <span className="safety-ico">
              <Icon name="check" />
            </span>
            <b>{t('逐文件身份冻结校验', 'Handle-Level Verification')}</b>
            <p>
              {t(
                '删除前核验每个普通文件唯一身份，自动跳过快捷链接、OneDrive 同步盘与正在被占用的文件。',
                'Verifies each file handle identity before deletion, skipping symlinks, OneDrive cloud folders, and locked files.',
              )}
            </p>
          </div>
          <div className="safety-card">
            <span className="safety-ico">
              <Icon name="spark" />
            </span>
            <b>{t('AI 只读顾问原则', 'Read-Only AI Advisor')}</b>
            <p>
              {t(
                'AI 没有任何写盘或删除权限，所有建议条目默认不勾选，最终清理决定权完全归你。',
                'AI has zero file-write or delete permissions. All AI suggestions stay unchecked until you decide.',
              )}
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
