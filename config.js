/*
 * 站点级配置（可选）。
 *
 * 如果你把套磁助手部署给别人使用，可以在这里填入自己的 Google OAuth 客户端 ID，
 * 这样访问者就不用各自去 Google Cloud 申请了（但你需要在 OAuth 同意屏幕里
 * 把他们加为“测试用户”，或者让应用通过 Google 的审核）。
 *
 * 留空时，每位使用者在应用的「设置」里填写自己的客户端 ID。
 * 客户端 ID 不是密钥，可以公开提交到仓库。
 */
window.TAOCI_CONFIG = {
  googleClientId: '',
};
