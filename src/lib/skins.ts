import type { ThemeId } from '../types';
import { isEnglish } from './i18n';

export interface FrostedSkin {
  id: ThemeId;
  code: string;
  name: string;
  short: string;
  desc: string;
  isDark: boolean;
  previewBg: string;
  previewWinBg: string;
  previewSideBg: string;
  previewMainBg: string;
  previewBorder: string;
  previewAccent: string;
  previewLine: string;
  treePalette: string[];
  treeText: string;
  treeSub: string;
}

export const SKINS: Record<ThemeId, FrostedSkin> = {
  'frost-light': {
    id: 'frost-light',
    code: 'A',
    name: '晨雾瓷白',
    short: '晨雾瓷白',
    desc: '淡蓝紫雾感底 · 高透乳白磨砂 · 纯白内高光细边与轻冷灰贴地影',
    isDark: false,
    previewBg: 'radial-gradient(60% 60% at 18% 18%, #d2def2, #e5e0ec 58%, #ece7e0)',
    previewWinBg: 'rgba(248, 249, 251, 0.78)',
    previewSideBg: 'rgba(236, 240, 245, 0.68)',
    previewMainBg: 'rgba(255, 255, 255, 0.80)',
    previewBorder: 'rgba(15, 23, 42, 0.10)',
    previewAccent: '#16181d',
    previewLine: 'rgba(15, 23, 42, 0.10)',
    treePalette: ['#7c9bb8', '#8c96b8', '#7ba89e', '#9aa6b2', '#a896ad', '#c2a684', '#86a9bf', '#93ad98'],
    treeText: '#ffffff',
    treeSub: 'rgba(255, 255, 255, 0.86)',
  },
  'smoked-dark': {
    id: 'smoked-dark',
    code: 'B',
    name: '曜石烟熏',
    short: '曜石烟熏',
    desc: 'Raycast / Linear 暗灰磨砂 · 哑光白主钮 · 零霓虹感',
    isDark: true,
    previewBg: 'radial-gradient(60% 60% at 20% 20%, #2b2f3c, #0a0b0e)',
    previewWinBg: 'rgba(20, 21, 25, 0.84)',
    previewSideBg: 'rgba(15, 16, 19, 0.72)',
    previewMainBg: 'rgba(26, 28, 34, 0.76)',
    previewBorder: 'rgba(255, 255, 255, 0.10)',
    previewAccent: '#f2f3f5',
    previewLine: 'rgba(255, 255, 255, 0.10)',
    treePalette: ['#4a5b73', '#56526e', '#3f635c', '#5a606c', '#6b5360', '#705e47', '#44606b', '#4d6150'],
    treeText: '#f4f5f7',
    treeSub: 'rgba(244, 245, 247, 0.72)',
  },
  'warm-sand': {
    id: 'warm-sand',
    code: 'C',
    name: '暖沙纸雾',
    short: '暖沙纸雾',
    desc: '温润燕麦磨砂白 · 克制赤橙点缀 · 柔和亲和耐看',
    isDark: false,
    previewBg: 'radial-gradient(60% 60% at 20% 20%, #eadfd2, #e2e0db)',
    previewWinBg: 'rgba(251, 249, 246, 0.80)',
    previewSideBg: 'rgba(244, 240, 234, 0.70)',
    previewMainBg: 'rgba(255, 254, 252, 0.82)',
    previewBorder: 'rgba(28, 25, 23, 0.10)',
    previewAccent: '#e0562b',
    previewLine: 'rgba(28, 25, 23, 0.10)',
    treePalette: ['#c97b5d', '#8e9b90', '#b89b72', '#7f93a3', '#a68782', '#9b957c', '#b5886d', '#87969e'],
    treeText: '#ffffff',
    treeSub: 'rgba(255, 255, 255, 0.86)',
  },
  'glacier-dark': {
    id: 'glacier-dark',
    code: 'D',
    name: '冰川通透 · 暗',
    short: '冰川暗雾',
    desc: '莫兰迪柔光透底 · 纯中性强模糊暗雾玻璃',
    isDark: true,
    previewBg: 'radial-gradient(55% 65% at 20% 22%, #6d89a8, transparent 66%), radial-gradient(55% 60% at 80% 20%, #8f7e99, transparent 64%), #2d3642',
    previewWinBg: 'rgba(28, 30, 36, 0.48)',
    previewSideBg: 'rgba(22, 24, 30, 0.36)',
    previewMainBg: 'rgba(255, 255, 255, 0.08)',
    previewBorder: 'rgba(255, 255, 255, 0.24)',
    previewAccent: 'rgba(255, 255, 255, 0.92)',
    previewLine: 'rgba(255, 255, 255, 0.16)',
    treePalette: ['#5d7a96', '#726682', '#4f7378', '#7d7369', '#62786c', '#697287', '#7d6b75', '#556f80'],
    treeText: '#ffffff',
    treeSub: 'rgba(255, 255, 255, 0.78)',
  },
  'glacier-light': {
    id: 'glacier-light',
    code: 'D2',
    name: '冰川通透 · 浅',
    short: '冰川浅雾',
    desc: '莫兰迪柔光透底 · 纯中性高透浅雾玻璃',
    isDark: false,
    previewBg: 'radial-gradient(55% 65% at 20% 22%, #9db7d4, transparent 66%), radial-gradient(55% 60% at 80% 20%, #c6b6cf, transparent 64%), #cbd3dc',
    previewWinBg: 'rgba(255, 255, 255, 0.54)',
    previewSideBg: 'rgba(255, 255, 255, 0.38)',
    previewMainBg: 'rgba(255, 255, 255, 0.60)',
    previewBorder: 'rgba(255, 255, 255, 0.72)',
    previewAccent: '#161922',
    previewLine: 'rgba(15, 23, 42, 0.12)',
    treePalette: ['#6a89a8', '#84789c', '#628f96', '#9a8a78', '#6f9482', '#73829e', '#967c8a', '#63849c'],
    treeText: '#ffffff',
    treeSub: 'rgba(255, 255, 255, 0.88)',
  },
  'lacquer-gold': {
    id: 'lacquer-gold',
    code: 'E',
    name: '漆木鎏金',
    short: '漆木鎏金',
    desc: '乌木哑光黑漆 · 典藏香槟烫金发丝边 · 克制全息斜扫微光',
    isDark: true,
    previewBg:
      'radial-gradient(56% 58% at 20% 18%, rgba(214, 168, 96, 0.34), transparent 64%), radial-gradient(50% 54% at 82% 84%, rgba(164, 114, 128, 0.24), transparent 66%), #0d0c0f',
    previewWinBg: 'rgba(19, 17, 21, 0.86)',
    previewSideBg: 'rgba(14, 13, 16, 0.78)',
    previewMainBg: 'rgba(26, 23, 28, 0.78)',
    previewBorder: 'rgba(226, 193, 134, 0.30)',
    previewAccent: 'linear-gradient(135deg, #ebd09b, #c5964f)',
    previewLine: 'rgba(226, 193, 134, 0.16)',
    treePalette: ['#b89258', '#8d6c7a', '#6d7f76', '#9e7c5a', '#7c6e8a', '#a88464', '#637a84', '#8b7a5e'],
    treeText: '#faf6ee',
    treeSub: 'rgba(250, 246, 238, 0.76)',
  },
  'industrial-alu': {
    id: 'industrial-alu',
    code: 'F',
    name: '精密铝灰',
    short: '精密铝灰',
    desc: '哑光阳极氧化铝机身 · 极细上下斜角浮雕 · 国际橙精密点缀',
    isDark: false,
    previewBg: 'radial-gradient(62% 62% at 24% 20%, #eceee9, #dcdfda)',
    previewWinBg: 'rgba(235, 236, 233, 0.90)',
    previewSideBg: 'rgba(226, 228, 224, 0.84)',
    previewMainBg: 'rgba(243, 244, 241, 0.92)',
    previewBorder: 'rgba(18, 22, 26, 0.14)',
    previewAccent: '#eb4d1e',
    previewLine: 'rgba(18, 22, 26, 0.11)',
    treePalette: ['#d95a32', '#64737c', '#7b8779', '#9c8669', '#6e768c', '#a8725b', '#5d7b7e', '#867a72'],
    treeText: '#ffffff',
    treeSub: 'rgba(255, 255, 255, 0.88)',
  },
};

export const SKIN_ORDER: ThemeId[] = [
  'frost-light',
  'lacquer-gold',
  'industrial-alu',
  'smoked-dark',
  'warm-sand',
  'glacier-dark',
  'glacier-light',
];

export function normalizeTheme(id?: string): ThemeId {
  if (id && id in SKINS) return id as ThemeId;
  return 'frost-light';
}

export function getSkin(id?: string): FrostedSkin {
  return SKINS[normalizeTheme(id)];
}

export const SKINS_EN: Record<ThemeId, { name: string; short: string; desc: string }> = {
  'frost-light': {
    name: 'Frost Light',
    short: 'Frost Light',
    desc: 'Cool mist base · airy frosted porcelain glass · crisp white inner bevels',
  },
  'smoked-dark': {
    name: 'Smoked Dark',
    short: 'Smoked Dark',
    desc: 'Restrained graphite glass · matte white primary actions · zero neon glare',
  },
  'warm-sand': {
    name: 'Warm Sand',
    short: 'Warm Sand',
    desc: 'Warm oatmeal paper glass · terracotta accents · gentle and easy on the eyes',
  },
  'glacier-dark': {
    name: 'Glacier Glass · Dark',
    short: 'Glacier Dark',
    desc: 'Morandi soft backdrop · deep translucent frosted dark glass',
  },
  'glacier-light': {
    name: 'Glacier Glass · Light',
    short: 'Glacier Light',
    desc: 'Morandi soft backdrop · airy translucent frosted light glass',
  },
  'lacquer-gold': {
    name: 'Lacquer Gold',
    short: 'Lacquer Gold',
    desc: 'Matte ebony lacquer · champagne gold hairlines · subtle holographic sheen',
  },
  'industrial-alu': {
    name: 'Industrial Aluminum',
    short: 'Industrial Alu',
    desc: 'Anodized matte aluminum · crisp bevels · international orange accents',
  },
};

export function getSkinDisplay(id?: string, en = isEnglish()): { name: string; short: string; desc: string } {
  const norm = normalizeTheme(id);
  if (en) return SKINS_EN[norm];
  const s = SKINS[norm];
  return { name: s.name, short: s.short, desc: s.desc };
}

export function applySkinToRoot(id?: string): FrostedSkin {
  const skin = getSkin(id);
  document.documentElement.dataset.theme = skin.id;
  document.documentElement.style.colorScheme = skin.isDark ? 'dark' : 'light';
  return skin;
}
