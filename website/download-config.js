// Cleara 官网下载源与开源信息配置
// 默认启用同域直下（Cloudflare Pages 托管 /releases/latest/Cleara-windows-x64-portable.exe），免绑卡、不限流量、国内可直接访问。
window.CLEARA_CONFIG = {
  // 1. GitHub 开源仓库（owner/repo），用于源码审计与 GitHub Releases 备用下载
  githubRepo: 'privatevoidyou/Cleara',

  // 2. 当前默认展示版本（页面加载后会自动读取同域 /releases/latest/latest.json 或 GitHub API 实时对齐）
  fallbackVersion: '0.7.0',

  // 3. 默认开启同域直下（从当前 Cloudflare Pages 站点的 ./releases/latest/ 直接下载便携版）
  preferSameOrigin: true,

  // 4. 可选：独立外部镜像域名（如后续绑定 Cloudflare R2 自定义域名 'https://dl.yourdomain.com'，末尾不加斜杠；留空 '' 则使用同域直下）
  r2BaseUrl: '',

  // 5. 开源与开发者主页卡片（留空 url: '' 的条目会自动隐藏，避免空白跳转）
  creator: {
    name: '100% 开源透明 · 持续打磨真能用上的清爽工具',
    tagline: '所有源码、删除红线守卫与云端自动编译流程全部公开可查，零广告、零遥测、零捆绑。',
    badge: 'Indie Builder · MIT Open Source',
    socials: [
      {
        label: 'GitHub 开源仓库',
        desc: '查看完整 Rust + React 源码与安全红线，欢迎 Star',
        url: 'https://github.com/privatevoidyou/Cleara',
        tag: 'Source',
      },
      {
        label: '版本发布与构建记录',
        desc: '查看历次版本更新日志与公开 SHA-256 校验码',
        url: 'https://github.com/privatevoidyou/Cleara/releases',
        tag: 'Releases',
      },
      {
        label: '问题反馈与建议',
        desc: '遇到软件兼容或新缓存规则需求，欢迎提 Issue',
        url: 'https://github.com/privatevoidyou/Cleara/issues',
        tag: 'Issues',
      },
      // 如需展示个人自媒体主页，填入你的真实主页链接即可自动显示：
      { label: 'B 站主页', desc: '开发日志与实用工具实测视频', url: '', tag: 'Bilibili' },
      { label: '抖音账号', desc: '60 秒看懂一个真能用的 AI 工具', url: '', tag: 'Douyin' },
      { label: 'X (Twitter)', desc: 'Build in Public · 独立开发日常', url: '', tag: 'X' },
    ],
  },
};
