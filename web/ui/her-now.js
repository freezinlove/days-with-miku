// Fall back to the activity category without exposing tool arguments or task titles.
function activityLine(tool, file, own) {
  switch (tool) {
    case 'bash': case 'powershell': return '正在终端里运行命令';
    case 'work_deliver': return '在整理要交给你的文件';
    case 'web_search': return own ? '在网上闲逛' : '在帮你找资料';
    case 'source_check': return own ? '在翻资料' : '在帮你核对出处';
    case 'get_search_content': case 'fetch_content': return own ? '在读一篇文章' : '在细看找到的资料';
    case 'write': case 'edit':
      if (/\.(md|txt)$/i.test(file ?? '')) return own ? '在记点东西' : '在帮你写文档';
      if (own) return tool === 'edit' ? '在捣鼓之前做的东西' : '在做一个小东西';
      if (/\.(?:[cm]?[jt]sx?|py|rs|go|css|html|cpp|java)$/i.test(file ?? '')) return '在帮你改代码';
      break;
    case 'read': case 'ls': case 'grep': case 'find': return own ? '在翻之前写的东西' : '在帮你翻资料';
  }
  return own ? '在忙自己的事' : '在忙你交给她的事';
}

const lines = {
  idle: ['在想待会儿吃什么好呢', '正在很认真地发呆', '脑袋里好像在放音乐', '刚才想到的事又忘掉了'],
  playing: ['已经说过三次最后一局了', '好像跟这一关杠上了', '好像又忘了时间', '玩得还挺投入'],
  sleepy: ['眼皮已经偷偷合上好几回了', '看来是瞌睡虫占了上风', '正在和眼皮进行最后的较量'],
  asleep: ['睡得连头发都安静了', '不知道梦到什么好吃的了', '正在梦里偷偷充电'],
  waking: ['醒了，但还没完全醒', '有一半还在梦里', '好像还在回味刚才的梦'],
  reply: ['拇指忙起来了', '在给你回消息'],
  reading: ['在看新消息', '看得还挺仔细'],
  typing: ['键盘倒是一刻也没闲着', '看起来比刚才还忙', '手指还没下班', '一敲起来就停不下来了'],
  'handheld-pickup': ['掌机又被她惦记上了'],
  'handheld-dock': ['这回真的玩完了'],
  'handheld-message': ['这局得先放一放了'],
  'phone-pickup': ['伸手去够手机了'],
  'phone-putdown': ['看完啦，手机归位'],
  'seated-greeting': ['在跟你打招呼呢'],
  'chin-rest': ['好像遇到了什么世纪难题'],
  'headphone-listen': ['听得还挺认真'],
  'recline-and-yawn': ['这个哈欠多少有点没忍住'],
};

function activity({ action, reply }) {
  switch (action) {
    case 'seated-idle': case 'typing-to-idle': return 'idle';
    case 'handheld-play': return 'playing';
    case 'fall-asleep': return 'sleepy';
    case 'sleep-breathing': return 'asleep';
    case 'wake-up': case 'sleep-message': case 'wake-to-phone': return 'waking';
    case 'idle-message': case 'idle-to-phone': case 'handheld-to-phone': return 'phone-pickup';
    case 'phone-reading': return reply ? 'reply' : 'reading';
    case 'phone-putdown-idle': return 'phone-putdown';
    case 'idle-to-typing': case 'phone-to-typing': return 'typing';
    default: return action;
  }
}

// Observe changes even with the pointer away. Hovering again keeps the same line.
export function createHerNow(store, random = Math.random) {
  const previous = new Map();
  let current, line;
  return scene => {
    const tasks = store.activeTasks();
    const own = store.state.activity;
    if (tasks.length || own?.running) current = undefined;
    if (tasks.length) {
      let latest, caption;
      for (const task of tasks) {
        const step = store.preview(task.runId);
        if (!step) continue;
        if (step.progress && (!caption || step.stepSeq > caption.stepSeq)) caption = step;
        if (!latest || (step.stepSeq ?? 0) > (latest.stepSeq ?? 0)) latest = step;
      }
      return caption?.progress ?? activityLine(latest?.tool ?? latest?.outputName, latest?.toolDetail, false);
    }
    if (own?.running) return own.progress ?? activityLine(own.step?.tool, own.step?.detail, true);
    const key = activity(scene);
    if (key !== current) {
      current = key;
      const choices = lines[key] ?? lines.idle;
      const available = choices.length === 1 ? choices : choices.filter(text => text !== previous.get(key));
      line = available.length === 1 ? available[0] : available[Math.floor(random() * available.length)];
      previous.set(key, line);
    }
    return line;
  };
}
