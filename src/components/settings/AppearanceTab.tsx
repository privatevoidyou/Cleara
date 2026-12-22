import { useShallow } from 'zustand/react/shallow';
import { useI18n } from '../../lib/i18n';
import { getSkinDisplay, SKIN_ORDER, SKINS } from '../../lib/skins';
import { useStore } from '../../state/store';
import { HoloFoilCard } from '../LiquidKit';
import type { SettingsFormBridge } from './shared';

export function AppearanceTab({
  formRef,
  setForm,
  saveChainRef,
}: Pick<SettingsFormBridge, 'formRef' | 'setForm' | 'saveChainRef'>) {
  const { t, isEn } = useI18n();
  const { theme, setTheme } = useStore(
    useShallow((s) => ({ theme: s.theme, setTheme: s.setTheme })),
  );

  return (
    <section className="ssec glass-sheet">
      <div className="ssec-head">
        <div>
          <h4>{t('材质皮肤', 'Themes')}</h4>
          <p className="desc">
            {t(
              '点击即刻切换，覆盖主窗、弹窗与悬浮内存加速窗。',
              'Applies instantly to the main window, sheets, and tray RAM popover.',
            )}
          </p>
        </div>
        <span className="ssec-meta">{t(`${SKIN_ORDER.length} 套主题`, `${SKIN_ORDER.length} themes`)}</span>
      </div>
      <div className="skin-grid">
        {SKIN_ORDER.map((id) => {
          const sk = SKINS[id];
          const disp = getSkinDisplay(id, isEn);
          const active = theme === id;
          return (
            <HoloFoilCard
              key={id}
              as="button"
              maxDeg={2.8}
              foil={id === 'lacquer-gold' ? 'gold' : 'subtle'}
              className={`skin-thumb ${active ? 'on' : ''}`}
              onClick={() => {
                const next = { ...formRef.current, theme: id };
                formRef.current = next;
                setForm(next);
                saveChainRef.current = saveChainRef.current.then(() =>
                  setTheme(id).catch(() => {}),
                );
              }}
            >
              <div className="skin-stage" style={{ background: sk.previewBg }}>
                <div
                  className="skin-mini-win"
                  style={{
                    background: sk.previewWinBg,
                    border: `1px solid ${sk.previewBorder}`,
                  }}
                >
                  <div
                    style={{
                      background: sk.previewSideBg,
                      borderRight: `1px solid ${sk.previewLine}`,
                      padding: 6,
                    }}
                  >
                    <div
                      style={{
                        height: 5,
                        borderRadius: 2,
                        background: sk.previewMainBg,
                        marginBottom: 4,
                      }}
                    />
                    <div
                      style={{
                        height: 3.5,
                        width: '72%',
                        borderRadius: 2,
                        background: sk.previewLine,
                        marginBottom: 3,
                      }}
                    />
                    <div
                      style={{
                        height: 3.5,
                        width: '55%',
                        borderRadius: 2,
                        background: sk.previewLine,
                      }}
                    />
                  </div>
                  <div style={{ background: sk.previewMainBg, padding: 6 }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        marginBottom: 5,
                      }}
                    >
                      <div
                        style={{
                          height: 7,
                          width: '38%',
                          borderRadius: 2,
                          background: sk.previewAccent,
                        }}
                      />
                      <div
                        style={{
                          height: 7,
                          width: '24%',
                          borderRadius: 3,
                          background: sk.previewAccent,
                        }}
                      />
                    </div>
                    <div
                      style={{
                        height: 30,
                        borderRadius: 4,
                        border: `1px solid ${sk.previewLine}`,
                      }}
                    />
                  </div>
                  <div
                    style={{
                      background: sk.previewSideBg,
                      borderLeft: `1px solid ${sk.previewLine}`,
                    }}
                  />
                </div>
              </div>
              <div className="skin-meta">
                <div className="skin-meta-top">
                  <b>
                    {sk.code} · {disp.name}
                  </b>
                  {active ? <em>{t('使用中', 'Active')}</em> : null}
                </div>
                <span>{disp.desc}</span>
              </div>
            </HoloFoilCard>
          );
        })}
      </div>
    </section>
  );
}
