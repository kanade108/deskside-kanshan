# 桌面版知乎登录

单实例 Node 服务负责与知乎交换授权码、读取昵称和保存短期令牌。桌面端使用系统浏览器授权，成功后回到发起登录的桌面进程。桌面会话保存在内存中，退出看山后需要重新登录。

## 赛事配置

1. 从赛事项目领取 App ID 和 App Key。将实际回调地址登记为本服务域名上的独立 HTTPS 路径，例如 `https://login.your-domain.example/zhihu/callback`。登记的路径、末尾斜杠和固定查询参数须完全匹配。
2. 在服务端部署环境配置 `ZHIHU_OAUTH_APP_ID`、`ZHIHU_OAUTH_APP_KEY` 和 `ZHIHU_OAUTH_REDIRECT_URI`。要让用户查看近期公开收藏，再配置作品方的 `ZHIHU_ACCESS_SECRET`。单纯登录无需这项配置。
3. 运行 `node services/zhihu-login.cjs`，用 HTTPS 反向代理将该域名的回调路径和 `/desktop/*` 转给本机服务。默认监听 127.0.0.1:8789，端口可用 `PORT` 设置。禁止代理记录授权回调的查询参数和凭证请求头。重启服务会让内存会话失效。
4. 桌面应用通过公开配置 `KANSHAN_ZHIHU_LOGIN_ORIGIN` 读取服务源，例如 `https://login.your-domain.example`。只分发服务地址。用户不必填写赛事凭证。未配置服务时可使用公共讨论。

## 验证

在桌面目录运行 `node --test test/zhihu-account.test.cjs` 可验证本地桌面回调、身份匹配、拒绝、退出与收藏访问。该测试使用模拟知乎响应。

实际联调时，通过系统浏览器登录测试账号并确认授权，核对桌面显示的昵称，再主动点「我的收藏」。赛事资料记录过授权回调缺失 `state` 的情况，遇到时本服务会拒绝登录。上线前须确认知乎能原样返回此次请求的 `state`。注册回调校验、同浏览器 Cookie 和短期票据会同时校验。修改赛事配置后应重新完成一次真实登录、退出和失效验证。
