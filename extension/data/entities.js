/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Domains that belong to one owner and serve one another's pages, for "Your
 * lists" (lib/userLists.js). A request from one of them to another is the
 * owner's own business: linkedin.com loading static.licdn.com, youtube.com
 * loading www.gstatic.com. So a list entry blocks such a request, or strips
 * its cookies, only on other owners' sites; blocking licdn.com elsewhere
 * does not break linkedin.com itself.
 *
 * Left out on purpose: domains whose job is tracking (doubleclick.net,
 * google-analytics.com, facebook.net, omtrdc.net, demdex.net, top-mail.ru…),
 * so they are never exempted, and domains where the owner hosts other
 * people's content (blogspot.com, herokuapp.com, azureedge.net, aliyuncs.com…),
 * so a stranger's page is never treated as the owner's.
 */

const words = (s) => s.trim().split(/\s+/);

const GOOGLE_TLDS = words(`
  com ad ae al am as at az ba be bf bg bi bj bs bt by ca cat cd cf cg ch ci cl cm cn cv cz de dj dk dm dz
  ee es fi fm fr ga ge gg gl gm gr gy hn hr ht hu ie im iq is it je jo kg ki kz la li lk lt lu lv md me mg
  mk ml mn mu mv mw ne nl no nr nu pl pn ps pt ro rs ru rw sc se sh si sk sm sn so sr st td tg tl tm tn to
  tt vu ws
  co.ao co.bw co.ck co.cr co.id co.il co.in co.jp co.ke co.kr co.ls co.ma co.mz co.nz co.th co.tz co.ug
  co.uk co.uz co.ve co.vi co.za co.zm co.zw
  com.af com.ag com.ar com.au com.bd com.bh com.bn com.bo com.br com.bz com.co com.cu com.cy com.do
  com.ec com.eg com.et com.fj com.gh com.gi com.gt com.hk com.jm com.kh com.kw com.lb com.ly com.mm
  com.mt com.mx com.my com.na com.ng com.ni com.np com.om com.pa com.pe com.pg com.ph com.pk com.pr
  com.py com.qa com.sa com.sb com.sg com.sl com.sv com.tj com.tr com.tw com.ua com.uy com.vc com.vn
`);

const EBAY_TLDS = words('com co.uk de fr it es ca com.au at ch be nl ie pl com.hk com.sg com.my ph');
const PINTEREST_TLDS = words('com co.uk de fr ca com.au es it jp com.mx at ch nz cl pt se dk');
const YANDEX_TLDS = words('ru com net md by kz ua uz az com.tr com.am com.ge co.il ee lt lv tj tm');

export const ENTITIES = Object.freeze(
  [
    {
      name: 'Google',
      domains: [
        ...GOOGLE_TLDS.map((t) => `google.${t}`),
        ...words(`youtube.com youtu.be youtube-nocookie.com ytimg.com ggpht.com gstatic.com googleapis.com
          googlevideo.com googleusercontent.com gmail.com withgoogle.com gvt1.com gvt2.com android.com blogger.com`),
      ],
    },
    {
      name: 'Microsoft',
      domains: words(`microsoft.com microsoftonline.com msauth.net msftauth.net live.com live.net msn.com bing.com
        bing.net bingapis.com office.com office.net office365.com microsoft365.com cloud.microsoft static.microsoft
        outlook.com sharepoint.com onedrive.com skype.com xbox.com windows.com azure.com msocdn.com
        s-microsoft.com aka.ms microsoftstore.com visualstudio.com msedge.net`),
    },
    { name: 'LinkedIn', domains: words('linkedin.com linkedin.cn licdn.com lnkd.in') },
    {
      name: 'Meta',
      domains: words(`facebook.com fb.com fb.me fbcdn.net fbsbx.com instagram.com cdninstagram.com ig.me threads.net
        threads.com whatsapp.com whatsapp.net wa.me messenger.com m.me meta.com meta.ai oculus.com workplace.com`),
    },
    { name: 'X', domains: words('x.com twitter.com twimg.com t.co twttr.com pscp.tv periscope.tv') },
    { name: 'Yahoo', domains: words('yahoo.com yahoo.net yimg.com yahooapis.com aol.com aolcdn.com') },
    {
      name: 'LY Corporation (LINE, Yahoo! JAPAN, livedoor)',
      domains: words('yahoo.co.jp yimg.jp yahooapis.jp line.me line-scdn.net line-apps.com linecorp.com livedoor.com livedoor.jp livedoor.net'),
    },
    { name: 'Reddit', domains: words('reddit.com redd.it redditmedia.com redditstatic.com reddituploads.com redditinc.com') },
    { name: 'Pinterest', domains: [...PINTEREST_TLDS.map((t) => `pinterest.${t}`), 'pinimg.com', 'pin.it'] },
    {
      name: 'ByteDance',
      domains: words(`tiktok.com tiktokv.com tiktokv.us tiktokv.eu tiktokw.us tiktokw.eu tiktokcdn.com tiktokcdn-us.com
        tiktokcdn-eu.com ttwstatic.com ibytedtos.com ibyteimg.com byteoversea.com bytedance.com capcut.com douyin.com
        douyinpic.com snssdk.com pstatp.com toutiao.com`),
    },
    { name: 'Twitch', domains: words('twitch.tv twitchcdn.net ttvnw.net jtvnw.net live-video.net twitchsvc.net ext-twitch.tv') },
    { name: 'Discord', domains: words('discord.com discordapp.com discordapp.net discord.gg discord.media discordcdn.com dis.gd') },
    { name: 'Dropbox', domains: words('dropbox.com dropboxstatic.com dropboxusercontent.com dropboxapi.com db.tt') },
    {
      name: 'Atlassian',
      domains: words('atlassian.com atlassian.net atl-paas.net jira.com trello.com trellocdn.com bitbucket.org statuspage.io loom.com'),
    },
    {
      name: 'Salesforce (Slack, Tableau)',
      domains: words(`salesforce.com force.com sfdcstatic.com salesforceliveagent.com visualforce.com salesforce-sites.com
        slack.com slack-edge.com slack-imgs.com slack-files.com slack-redir.net tableau.com`),
    },
    {
      name: 'HubSpot',
      domains: words(`hubspot.com hubspot.net hsforms.com hsforms.net hs-scripts.com hsappstatic.net hubapi.com usemessages.com
        hubspotusercontent-na1.net hubspotusercontent-eu1.net hubspotusercontent10.net hubspotusercontent20.net`),
    },
    { name: 'Adobe', domains: words('adobe.com adobe.io adobelogin.com adobecc.com typekit.net typekit.com behance.net') },
    {
      name: 'Alibaba',
      domains: words(`alibaba.com aliexpress.com aliexpress.ru aliexpress.us alicdn.com aliyun.com alibabacloud.com alipay.com
        alipayobjects.com taobao.com tmall.com 1688.com taobaocdn.com tbcdn.cn alibabausercontent.com alibaba-inc.com`),
    },
    { name: 'Baidu', domains: words('baidu.com baidustatic.com bdstatic.com bcebos.com bdimg.com baidupcs.com baidubce.com hao123.com') },
    { name: 'Tencent', domains: words('qq.com gtimg.com gtimg.cn qpic.cn qlogo.cn idqqimg.com qcloud.com tencent.com tencentcloud.com wechat.com tenpay.com') },
    { name: 'Naver', domains: words('naver.com naver.net pstatic.net navercorp.com naver.me') },
    { name: 'Kakao', domains: words('kakao.com kakaocdn.net daum.net daumcdn.net kakaocorp.com kakaopay.com') },
    {
      name: 'VK',
      domains: words(`vk.com vk.ru vk.me vkontakte.ru vkuser.net vkuservideo.net userapi.com vk-cdn.net vkvideo.ru mail.ru
        imgsmail.ru mycdn.me ok.ru okcdn.ru odnoklassniki.ru`),
    },
    { name: 'Yandex', domains: [...YANDEX_TLDS.map((t) => `yandex.${t}`), 'ya.ru', 'yastatic.net', 'yandex.st'] },
    {
      name: 'Bilibili',
      domains: words('bilibili.com hdslb.com biliapi.net biliapi.com bilivideo.com bilivideo.cn bilibili.tv biligame.com b23.tv acgvideo.com'),
    },
    { name: '58.com', domains: words('58.com 58.com.cn 58cdn.com.cn') },
    { name: 'Sina Weibo', domains: words('weibo.com weibo.cn sinaimg.cn sina.com.cn sina.cn weibocdn.com sinajs.cn') },
    { name: 'Snap', domains: words('snapchat.com snap.com sc-static.net sc-cdn.net snapkit.com bitmoji.com') },
    { name: 'eBay', domains: [...EBAY_TLDS.map((t) => `ebay.${t}`), 'ebaystatic.com', 'ebayimg.com', 'ebaydesc.com'] },
    { name: 'Sber', domains: words('sber.ru sberbank.ru sbrf.ru sberbank.com') },
    { name: 'T-Bank', domains: words('tinkoff.ru tbank.ru tcsbank.ru') },
    { name: 'Rambler', domains: words('rambler.ru rl0.ru rambler-co.ru') },
    { name: 'Avito', domains: words('avito.ru avito.st') },
    { name: 'Quora', domains: words('quora.com quoracdn.net') },
    { name: 'Spotify', domains: words('spotify.com scdn.co spotifycdn.com') },
    { name: 'SoundCloud', domains: words('soundcloud.com sndcdn.com') },
    { name: 'Disqus', domains: words('disqus.com disquscdn.com') },
    { name: 'Automattic (WordPress.com)', domains: words('wordpress.com wp.com wp.me gravatar.com jetpack.com automattic.com') },
    { name: 'Intercom', domains: words('intercom.com intercom.io intercomcdn.com intercomcdn.eu intercomassets.com intercomassets.eu') },
    { name: 'JPMorgan Chase', domains: words('chase.com chasecdn.com jpmorganchase.com jpmorgan.com') },
  ].map((e) => Object.freeze({ name: e.name, domains: Object.freeze([...new Set(e.domains)]) })),
);
