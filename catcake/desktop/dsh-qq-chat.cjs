'use strict';

const qqSource = /\b(?:qq|tulpa)\b/i;
const otherProduct = /QQ\s*(?:音乐|邮箱|空间|浏览器|飞车|游戏)/i;
const otherPlatform = /微信|wechat|telegram|discord/i;
const allGroups = /(?:全部|所有|各个|已选|已授权|订阅的)\s*(?:的\s*)?(?:qq\s*)?群(?!体|发|众)|各群(?!体|发|众)|(?:跨群|全群)\s*(?:搜|查|检索|汇总|总结)/i;
const groupConversation = /群(?:聊|消息|简报|(?:里|内|最近|今天|昨天|这几天).{0,12}聊)|消息群(?:搜|检索)/;
const excludedRequest = /^(?:请)?记住[：:,，]|导出|附件|(?:别|不要|禁止|不用|无需)(?:再)?\s*(?:读|查|看|调用|搜|用|访问|获取|使用|通过|跨群)/i;
const implementationTopic = /代码|脚本|机器人|开发|教程|设计|方案|实现原理|怎么实现|接入流程|是否安全/;
const QQ_LIMITS = Object.freeze({ recent: 30, maximum: 50, search: 20, messages: 150, characters: 32000, calls: 3 });

function withoutQuotedText(request) {
  return request.replace(/[「“"‘'][^」”"’']*[」”"’']/gu, ' ');
}

function asksAboutCapabilities(question) {
  const limits = /限制(?:在|是|有|吗|哪|什么|[？?。]|$)|什么限制|有何限制|哪些限制|瓶颈|上限|能力范围|支持哪些/;
  const support = /如何|怎么(?:查|搜|同步|更新|用)|能否|能不能|可不可以|是否(?:支持|可以|能)|(?:能|可以|支持|会).{0,24}(?:吗|么|不)[？?。!！]*$|(?:为什么|怎么).{0,32}(?:两个|查不到|搜不到)/;
  return limits.test(question) || support.test(question);
}

function requestsChatLab(prompt) {
  const request = prompt.trim();
  if (request.length > 1000 || excludedRequest.test(request)) return false;
  if (/^\/chatlab\s+\S/i.test(request)) return true;
  const instruction = withoutQuotedText(request);
  if (implementationTopic.test(instruction) || asksAboutCapabilities(instruction) || /怎么|会不会|安全吗/.test(instruction)) return false;
  return /^(?:请|请你|帮我|请帮我)?\s*(?:用|使用|通过|从|只查|查一下|查询|搜索)\s*chatlab\b.*(?:查|搜|找|看|读|分析|列出|总结|记录|消息|会话)/i.test(instruction);
}

function isQqCapabilityQuestion(prompt) {
  if (typeof prompt !== 'string') return false;
  const request = prompt.trim();
  if (request.length > 1000 || otherProduct.test(request) || otherPlatform.test(request)
      || excludedRequest.test(request) || requestsChatLab(request)) return false;
  const question = withoutQuotedText(request);
  if (implementationTopic.test(question)) return false;
  const groupTopic = groupConversation.test(question) || allGroups.test(question)
    || (qqSource.test(question) && /群|聊天|消息|记录|简报|查询|搜索|插件|chatlab/i.test(question));
  if (!groupTopic || !/查|搜|检索|读取|访问|同步|更新|全量|接入|授权|工具|插件/.test(question)) return false;
  return asksAboutCapabilities(question);
}

function requestsQqSetup(prompt) {
  if (typeof prompt !== 'string') return false;
  const request = prompt.trim();
  if (/^\/qq(?:\s+(?:状态|连接|接入|重试|设置))?$/i.test(request)) return true;
  if (/^\/(?:qq|chatlab)\s/i.test(request) || otherProduct.test(request)) return false;
  if (/(?:安装|配置|运行|接入|重试|install)\s*[「“"‘']?(?:@powercess\/)?qq-mcp\b/i.test(request)) return true;
  const instruction = withoutQuotedText(request);
  if (/\bqq[-_ ]?mcp\b|\bqq\s*(?:消息)?(?:中间件|连接器|数据源)/i.test(instruction)) return true;
  if (!/\bqq\b/i.test(instruction) || otherPlatform.test(instruction)) return false;
  if (/端口|服务令牌|怎么填|不会填/.test(instruction)) return true;
  if (implementationTopic.test(instruction)) return false;
  return /(?:连接|接入|绑定|授权|配置|对接|连上|连不上|重连|安装)\s*(?:一下|我的|本机的?)?\s*qq\b/i.test(instruction)
    || /\bqq\s*(?:的?聊天记录|消息)?\s*(?:怎么|如何|的)?\s*(?:连接|接入|绑定|授权|配置|对接|连上|连不上|重连)/i.test(instruction);
}

function isShortSetupFollowUp(request) {
  if (typeof request !== 'string' || request.length > 60) return false;
  const followUp = request.replace(/[\s，,。.!！?？]/gu, '');
  const retry = /^(?:请|麻烦)?(?:你|帮我|你帮我)?(?:再试(?:试|一下|下|一次)?|重试(?:一下|一次)?|再来一次|重新连接|还是不行|继续|自己弄|帮我弄)(?:吧|啊)?$/;
  const needsHelp = /^我?(?:不会填写?|不知道怎么填|怎么填|不会弄|找不到|不想找|不想查)(?:也不想[找查])?(?:路径|文件|端口|令牌)?[啊呢]?$/;
  return retry.test(followUp) || needsHelp.test(followUp);
}

function isQqFollowUp(request, messages) {
  if (!isShortSetupFollowUp(request)) return false;
  // Older conversations may contain several ordinary retries before this routing guard existed.
  const previous = messages.findLast(message => message?.role === 'user'
    && (message.privateQq || !isShortSetupFollowUp(message.text)));
  return previous?.privateQq === true || requestsQqSetup(previous?.text);
}

// Context can request a status check only. Never replay a past query or infer its scope.
function resolveQqRequest(prompt, messages = []) {
  if (typeof prompt !== 'string') return '';
  const request = prompt.trim();
  if (requestsQqSetup(request) || isQqFollowUp(request, messages)) return '/qq';
  if (/^\/(?:qq|chatlab)(?:\s|$)/i.test(request) || isQqCapabilityQuestion(request)
      || requestsChatLab(request) || shouldOfferQqDigest({ prompt: request })
      || (qqSource.test(request) && /联系人|私聊|好友/.test(request) && !otherProduct.test(request)
        && !excludedRequest.test(request) && !implementationTopic.test(request))) return request;
  return '';
}

function isPrivateQqRequest(prompt) {
  return Boolean(resolveQqRequest(prompt));
}

// Only the user's current plain desktop message can select groups, never model arguments or history.
function shouldOfferQqDigest({ prompt, attachmentIds = [], references = [], quotes = [], namedGroup = false }) {
  if (typeof prompt !== 'string' || attachmentIds.length || references.length || quotes.length) return false;
  const request = prompt.trim();
  if (/^\/qq$/i.test(request)) return true;
  if (request.length > 1000 || otherProduct.test(request)) return false;
  if (excludedRequest.test(request) || /\bchatlab\b/i.test(request) || isQqCapabilityQuestion(request)) return false;
  if (/^\/qq\s+/i.test(request)) return true;
  const instruction = withoutQuotedText(request);
  if (!namedGroup && ((!qqSource.test(instruction) && !allGroups.test(instruction))
      || /文件/.test(instruction) || implementationTopic.test(instruction))) return false;
  if (!qqSource.test(request) && otherPlatform.test(request)) return false;
  if (/(?:能|可以|支持|会)(?:直接)?(?:读取|查看|查询|访问|连接|读|查)\s*(?:qq|tulpa)/i.test(request)) return true;
  const shortRequest = /^(?:请|帮我|请帮我)?(?:看看|查查|[看查读](?:一下|下)?)?\s*qq\s*(?:那个|这个|群|群聊|简报|的?聊天记录|的?记录)[呢吗啊？?。!！]*$/i;
  if (shortRequest.test(request)) return true;
  const asksForActivity = /查|读|看|总结|汇总|整理|概括|简报|摘要|聊|有什么|有啥|发生|动态|活动|最近|提到|说了|通知|讨论|哪些|多少|搜|检索|消息|记录|进展|最新/;
  return asksForActivity.test(request) && (namedGroup || /群|聊天|消息|记录|简报|摘要|会话/.test(request));
}

function normalizeName(value) {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function selectChatGroups(prompt, groups) {
  // A quoted search term may itself be another authorized group's name or number.
  const request = normalizeName(prompt).replace(/(搜(?:索|一下)?|检索|关键词)\s*[:：]?\s*[「“"‘'][^」”"’']*[」”"’']/gu, '$1');
  const numbers = new Set(request.split(/\D+/));
  const numbered = groups.filter(group => {
    const number = group.id.split(':').at(-1);
    return /^\d{5,}$/.test(number) && numbers.has(number);
  });
  const named = groups.filter(group => {
    const label = normalizeName(group.label);
    if (!label) return false;
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const left = /^[a-z0-9]/.test(label) ? '(?<![a-z0-9])' : '';
    const right = /[a-z0-9]$/.test(label) ? '(?![a-z0-9])' : '';
    return new RegExp(left + escaped + right, 'u').test(request);
  });
  const selected = numbered.length ? numbered : named.filter(group => !named.some(other =>
    normalizeName(other.label) !== normalizeName(group.label) && normalizeName(other.label).includes(normalizeName(group.label))));
  if (!shouldOfferQqDigest({ prompt, namedGroup: selected.length > 0 }) || request === '/qq') return null;
  const matchedNames = selected.map(group => numbered.length ? group.id.split(':').at(-1) : normalizeName(group.label));
  if (new Set(matchedNames).size !== selected.length) return [];
  if (selected.length) return selected;
  const scope = withoutQuotedText(request);
  const directoryRequest = /群列表|群目录|多少个群|(?:列出|哪些).{0,6}群(?:名|号)?[呢吗？?。]*$/;
  if (allGroups.test(scope) && !directoryRequest.test(scope)) return groups;
  return []; // Ambiguous or unrecognized name: offer only the authorized directory.
}

function buildQqSourceGuidance(prompt) {
  if (otherProduct.test(prompt) || (!qqSource.test(prompt) && otherPlatform.test(prompt))
    || !(qqSource.test(prompt) || /\bchatlab\b/i.test(prompt) || groupConversation.test(prompt) || allGroups.test(prompt))) return '';
  return '【CatCake 数据来源】本轮没有内置 QQ 群消息工具，不能判断群消息或同步状态。不要根据历史回答假定仍可访问，不要搜索本机聊天库或索要密钥。用户提供的聊天摘录仅代表所给材料。\n本轮请求：\n';
}

function describeQqDigest({ unreadable, saved, paused, busy, lastCheck, singleReady }) {
  if (singleReady) return '「单群手动」已有本机简报，打开后可切换查看。原多群订阅的进度独立保存。';
  if (unreadable) return '本机授权已过期或无法解密，请在简报页重新授权。';
  if (!saved) return '尚未在 CatCake 启用 QQ 群消息与简报。打开后可安装 Tulpa 或连接已有服务，再选择目标群。';
  if (paused) return '简报已暂停。可查看已有简报，恢复后再检查群目录或整理新增消息。';
  if (busy) return '正在读取，请在设置中查看进度。';
  const progress = lastCheck ? '可查看简报收件箱。' : '尚未完成首次简报检查。';
  return `已保存订阅，${progress}可在设置中刷新消息池或检查群目录。`;
}

module.exports = { QQ_LIMITS, requestsChatLab, isQqCapabilityQuestion, isPrivateQqRequest, resolveQqRequest,
  shouldOfferQqDigest, describeQqDigest, buildQqSourceGuidance, selectChatGroups };
