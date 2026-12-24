import { animate } from './motion.js';
import { icon } from './panel.js';
import { helpIcon } from './tooltips.js';

export function localDay(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

export function atMidnight(callback) {
  let today = localDay(), timer;
  function check() {
    clearTimeout(timer);
    const now = new Date(), next = localDay(now);
    if (next !== today) { today = next; callback(); }
    timer = setTimeout(check, new Date(now).setHours(24, 0, 0, 10) - +now);
  }
  check();
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('focus', check);
    document.removeEventListener('visibilitychange', check);
  };
}

export function focusDuration(ms) {
  const minutes = Math.floor(ms / 60000);
  const hours = Math.floor(minutes / 60);
  if (!minutes) return Math.floor(ms / 1000) + ' 秒';
  return [hours && hours + ' 小时', minutes % 60 && minutes % 60 + ' 分钟'].filter(Boolean).join(' ');
}

export function activityDuration(ms) {
  if (!ms) return '0 分钟';
  return ms < 60000 ? '不足 1 分钟' : focusDuration(ms);
}

const numbers = new Intl.NumberFormat('zh-CN');
const usage = tokens => numbers.format(tokens) + ' Token';
const dateLabel = key => Number(key.slice(5, 7)) + '月' + Number(key.slice(8)) + '日';
const metrics = {
  focus: { name: '专注时间', icon: 'timer', value: 'focusMs', since: 'focusSince', format: activityDuration },
  token: { name: 'Token 活动', icon: 'box', value: 'tokens', since: 'tokenSince', format: usage },
  together: { name: '陪伴时长', icon: 'heart', value: 'togetherMs', since: 'togetherSince', format: activityDuration },
  both: { name: '同时显示', icon: 'grid' },
};
const views = [['day', '每天'], ['week', '每周'], ['total', '累计总量']];

// One physical-pixel pitch for both axes. The few spare pixels stay at
// the edges of the chart instead of widening individual rows and columns.
export function activityLayout(width, columns, ratio) {
  const pixels = Math.floor(width * ratio);
  const gapRatio = .22;
  const step = Math.max(4, Math.round(5 * ratio), Math.floor(pixels / (Math.max(columns, 1) - gapRatio)));
  const gap = Math.max(1, Math.round(step * gapRatio));
  return { step: step / ratio, side: (step - gap) / ratio, width: (columns * step - gap) / ratio };
}

function aggregate(days) {
  const elapsed = days.filter(d => d && !d.future);
  if (!elapsed.length) return;
  const values = elapsed.filter(d => d.value !== undefined);
  const value = values.length ? values.reduce((sum,d) => sum + d.value,0) : undefined;
  return {from:elapsed[0].key, to:elapsed.at(-1).key, value,
    incomplete:elapsed.some(d => d.incomplete || d.value === undefined)};
}

export function activityWeeks(data, metric, mode) {
  const config = metrics[metric];
  const first = String(data.year).padStart(4, '0') + '-01-01';
  const day = new Date(first + 'T12:00:00');
  const offset = (day.getDay() + 6) % 7;
  const entries = Array(offset).fill(null);
  // The right edge is the week containing today, even when its value is zero.
  // Future weekdays in that column remain neutral. A past year ends on Dec 31.
  while (day.getFullYear() === data.year) {
    const key = localDay(day), row = data.days[key];
    if (key > data.today && entries.length % 7 === 0) break;
    const future = key > data.today, incomplete = metric === 'token' && !!row?.incomplete;
    const value = future ? undefined : row?.[config.value] ?? (key >= data[config.since] && !incomplete ? 0 : undefined);
    entries.push({ key, value, future, incomplete });
    day.setDate(day.getDate() + 1);
  }
  let total = 0, cumulativePartial = false, hasCoverage = false;
  const weeks = [];
  for (let i = 0; i < entries.length; i += 7) {
    const days = entries.slice(i, i + 7);
    const week = aggregate(days);
    if (!week) break;
    total += week.value ?? 0;
    hasCoverage ||= week.value !== undefined;
    cumulativePartial ||= week.incomplete;
    if (mode === 'total') {
      week.value = hasCoverage ? total : undefined;
      week.incomplete = cumulativePartial;
    }
    weeks.push({ days, ...week, current:week.to === data.today });
  }
  const positive = entries.filter(d => d?.value > 0).map(d => d.value).sort((a, b) => a - b);
  const thresholds = [.25, .5, .75].map(fraction => positive[Math.floor((positive.length - 1) * fraction)]);
  const max = Math.max(0, ...weeks.map(w => w.value ?? 0));
  const months = Number(weeks.at(-1)?.to.slice(5, 7) ?? 0);
  return { weeks, months, total, thresholds, max, hasCoverage, partial: cumulativePartial };
}

const hour = 3600000;
// Minimum full scale, never a productivity target. Expand with the annual peak.
const minimum = { focus: [7 * hour, 70 * hour], together: [35 * hour, 350 * hour], token: [1000000, 10000000] };

export function monthOffset(month, offset) {
  const date = new Date(month + '-01T12:00:00');
  date.setMonth(date.getMonth() + offset);
  return localDay(date).slice(0, 7);
}

export function halfYear(years, end, metric, mode) {
  const months = Array.from({length:6}, (_, i) => monthOffset(end, i - 5));
  const weeks = [];
  let total = 0, hasCoverage = false, partial = false;
  for (const data of years) {
    const annual = activityWeeks(data, metric, mode);
    const scale = Math.max(annual.max, minimum[metric][mode === 'total' ? 1 : 0]);
    let previous;
    for (const w of annual.weeks) {
      if (w.from.slice(0,7) > end) break;
      const days = w.days.map(d => d && d.key.slice(0,7) >= months[0] && d.key.slice(0,7) <= end ? d : null);
      const week = aggregate(days);
      if (week) {
        total += week.value ?? 0;
        hasCoverage ||= week.value !== undefined;
        partial ||= week.incomplete;
        if (mode === 'total') {
          // Only the closing week may extend into the next page. Preserve the year-to-date prefix.
          if (week.to === w.to) {
            week.value = w.value;
            week.incomplete = w.incomplete;
          } else if (previous) {
            if (previous.value !== undefined) week.value = previous.value + (week.value ?? 0);
            week.incomplete ||= previous.incomplete;
          }
        }
        const height = week.value > 0 ? Math.max(1, Math.round(7 * week.value / scale)) : 0;
        weeks.push({ days, ...week, height, thresholds:annual.thresholds });
      }
      previous = w;
    }
  }
  return { weeks, months, total, hasCoverage, partial };
}

function summary(key, { total, hasCoverage }, description) {
  const { name, format } = metrics[key];
  const value = hasCoverage ? format(total).replace(/([\d,]+) (\S+)/g, (_, number, unit) =>
    `<span class="activity-quantity"><strong>${number}</strong> <span>${unit}</span></span>`) : '暂无记录';
  return '<span class="activity-summary-name">' + name + '</span>' +
    '<span class="activity-total">' + value + '</span>' + helpIcon(name + '统计说明', description);
}

export function activityCalendar(root, { api, focus, signal, today = localDay }) {
  let years = [], metric = 'focus', mode = 'day', data, ticket = 0, interval;
  root.innerHTML = `<div class="general-line activity-heading"><b>活动日历</b>${helpIcon('统计说明')}</div>
  <div class="activity-controls">
    <button type="button" class="activity-metric" popovertarget="activity-metrics" aria-haspopup="dialog" aria-expanded="false">
      <span>专注时间</span>${icon('back')}
    </button>
    <div id="activity-metrics" class="menu activity-metric-menu" popover role="dialog" aria-label="活动日历">
      <div role="menu" aria-label="统计指标">
      ${Object.entries(metrics).map(([key, item]) => `<button type="button" data-metric="${key}" role="menuitemradio" aria-checked="false" tabindex="-1">
        ${icon(item.icon)}<span>${item.name}</span>${icon('check')}
      </button>`).join('')}
      </div>
    </div>
    <div class="activity-modes" role="group" aria-label="统计视图">
      ${views.map(([key, label]) => `<button type="button" data-view="${key}" aria-pressed="false">${label}</button>`).join('')}
    </div>
  </div>
  <div class="activity-year">
    <button class="ib" type="button" data-shift="-6" aria-label="前六个月" disabled>${icon('back')}</button>
    <span class="activity-range" aria-live="polite"></span>
    <button type="button" data-today hidden>回到今天</button>
    <button class="ib" type="button" data-shift="6" aria-label="后六个月" disabled>${icon('back')}</button>
  </div>
  <p class="from activity-status" role="status"></p>
  <div class="activity-charts"></div>`;
  const $ = selector => root.querySelector(selector);
  const status = $('.activity-status'), charts = $('.activity-charts');
  const help = $('.activity-heading [data-help]'), trigger = $('.activity-metric'), menu = $('.activity-metric-menu');
  function metricDescription(key, plot) {
    const partial = (mode === 'total' ? '累计按自然年计算。' : '') + (plot.partial ? '仅统计已记录的日期。' : '');
    if (key === 'focus') return '专注记录自 ' + data.focusSince + ' 起。只统计番茄钟内实际经过的专注时间。' + partial;
    if (key === 'token') return 'Token 记录自 ' + data.tokenSince + ' 起。仅包含可核实的用量，实际费用以服务商账单为准。' + partial;
    let recent = '';
    if (shownEnd === current) {
      const month = data.today.slice(0,7);
      const ms = Object.entries(data.days).reduce((sum, [day, row]) => sum + (day.startsWith(month) ? row.togetherMs ?? 0 : 0), 0);
      recent = '今天 ' + activityDuration(data.days[data.today]?.togetherMs ?? 0) + '，本月 ' + activityDuration(ms) +
        '，今年 ' + activityDuration(activityWeeks(data, 'together', 'day').total) + '。';
    }
    return '累计相伴 ' + activityDuration(data.togetherTotalMs) + '。' + recent + '自 ' + data.togetherSince + ' 起统计。房间或 fufu 可见时计入陪伴，重叠只算一次。' + partial;
  }
  const items = [...menu.querySelectorAll('[data-metric]')];
  let columns = 0;
  function fit() {
    if (!columns) return;
    const size = activityLayout(root.getBoundingClientRect().width - 6, columns, devicePixelRatio);
    root.style.setProperty('--grid-step', size.step + 'px');
    root.style.setProperty('--cell-side', size.side + 'px');
    root.style.setProperty('--plot-width', size.width + 'px');
  }
  const observer = new ResizeObserver(fit);
  observer.observe(root);
  signal.addEventListener('abort', () => observer.disconnect(), {once:true});
  window.addEventListener('resize', fit, { signal });
  menu.addEventListener('toggle', () => {
    const open = menu.matches(':popover-open');
    trigger.setAttribute('aria-expanded', String(open));
    if (open) items.find(button => button.dataset.metric === metric).focus({ preventScroll: true });
  });
  trigger.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    menu.showPopover({ source: trigger });
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      menu.hidePopover();
      trigger.focus({ preventScroll: true });
      return;
    }
    const index = items.indexOf(document.activeElement);
    if (index < 0) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      items[index].click();
      return;
    }
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!move && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + move + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  });
  menu.addEventListener('focusout', event => {
    if (event.relatedTarget !== trigger && !menu.contains(event.relatedTarget)) menu.hidePopover();
  });
  let selected, hover, plots = [], current, shownEnd;
  const prev = $('[data-shift="-6"]'), next = $('[data-shift="6"]'), home = $('[data-today]');
  const daily = () => mode === 'day';
  function display(index) {
    for (const {section, points, fallback, name, format} of plots) {
      const grid = section.querySelector('.activity-grid');
      const point = points.get(index) ?? fallback;
      const pinned = points.get(selected)?.anchor;
      const old = grid.querySelector('.current');
      if (old !== pinned) {
        old?.classList.remove('current');
        pinned?.classList.add('current');
      }
      grid.querySelector('.highlight')?.classList.remove('highlight');
      point.anchor?.classList.add('highlight');
      const value = point.value === undefined ? '暂无记录' : format(point.value);
      const partial = point.incomplete && point.value !== undefined;
      const readout = section.querySelector('.activity-readout');
      readout.firstElementChild.textContent = point.date;
      readout.querySelector('strong').textContent = value;
      readout.querySelector('button').hidden = !partial;
      grid.setAttribute('aria-label', name + '，' + point.date + '，' + value + (partial ? '，部分记录' : '') + '，使用方向键查看详情');
    }
  }
  function select(index) {
    hover = undefined;
    selected = index;
    display(index);
  }
  function bindGrid(grid, points, end) {
    grid.onpointerover = event => {
      if (selected !== undefined) return;
      const target = event.target.closest('[data-point]');
      if (!target) return;
      const index = Number(target.dataset.point);
      if (hover === index) return;
      hover = index;
      display(index);
    };
    grid.onpointerleave = () => { hover = undefined; display(selected); };
    grid.onclick = event => {
      const target = event.target.closest('[data-point]');
      if (!target) return;
      const index = Number(target.dataset.point);
      grid.focus({preventScroll:true});
      select(selected === index ? undefined : index);
    };
    grid.onfocus = () => {
      if (selected === undefined && grid.matches(':focus-visible')) display(end);
    };
    grid.onblur = () => display(hover ?? selected);
    grid.onkeydown = event => {
      if (event.key === 'Escape' && (selected !== undefined || grid.querySelector('.highlight'))) {
        event.preventDefault(); event.stopPropagation();
        select(undefined);
        return;
      }
      const move = { ArrowLeft:-7, ArrowRight:7, ArrowUp:-1, ArrowDown:1 }[event.key];
      if (!move || (!daily() && Math.abs(move) === 1)) return;
      event.preventDefault();
      const index = (selected ?? end) + move;
      if (points.has(index)) select(index);
    };
  }

  function chart(key, section) {
    const plot = halfYear(years, shownEnd, key, mode);
    const { name, format } = metrics[key], { weeks, months } = plot;
    const together = metric === 'both';
    if (!section) {
      section = document.createElement('section');
      section.innerHTML = `<div class="activity-summary"></div>
        <div class="activity-grid-scroll">
          <div class="activity-grid" tabindex="0" role="group"></div>
          <div class="activity-months" aria-hidden="true"></div>
        </div>
        <div class="activity-readout"><span></span>${helpIcon('部分记录','部分日期尚未开始统计或记录不完整，仅显示已记录的数值。')}<strong></strong></div>`;
      charts.append(section);
    }
    section.className = 'activity-chart ' + key;
    section.dataset.key = key;
    const heading = section.firstElementChild;
    heading.hidden = !together;
    const description = metricDescription(key, plot);
    if (together) heading.innerHTML = summary(key, plot, description);
    else {
      heading.replaceChildren();
      help.dataset.help = description;
      help.setAttribute('aria-label', name + '统计说明');
    }
    const grid = section.querySelector('.activity-grid');
    const points = new Map();
    let end;
    while (grid.childElementCount > weeks.length) grid.lastElementChild.remove();
    weeks.forEach((w,x) => {
      let column = grid.children[x];
      if (!column) {
        column = document.createElement('div');
        column.className = 'activity-column';
        column.style.setProperty('--col',x);
        grid.append(column);
      }
      // Bar heights use all seven rows. Daily cells end at the last elapsed date.
      const rows = daily() ? w.days.findLastIndex(d => d && !d.future) + 1 : 7;
      while (column.childElementCount > rows) column.lastElementChild.remove();
      while (column.childElementCount < rows) {
        const cell = document.createElement('span');
        cell.className = 'activity-cell';
        cell.style.setProperty('--row',column.childElementCount);
        column.append(cell);
      }
      column.classList.toggle('year-start',x > 0 && w.from.endsWith('-01-01'));
      if (!daily()) {
        const range = w.from === w.to ? dateLabel(w.to) : dateLabel(w.from) + ' – ' + dateLabel(w.to);
        end = x*7+6;
        column.dataset.point = end;
        points.set(end,{...w, anchor:column, date:mode === 'total' ? '截至 ' + dateLabel(w.to) : range});
      } else delete column.dataset.point;
      for (let y=0;y<rows;y++) {
        const cell = column.children[y], d = w.days[y];
        let level;
        if (!daily()) {
          level = w.value === undefined ? 'missing' : y >= 7 - w.height ? 4 : 0;
        } else if (!d) level = 'blank';
        else if (d.value === undefined) level = 'missing';
        else level = d.value > 0 ? 1 + w.thresholds.filter(t=>d.value>t).length : 0;
        if (daily() && d) {
          const index = x*7+y;
          cell.dataset.point = index;
          points.set(index,{...d,anchor:cell,date:dateLabel(d.key) + ' · 周' + '一二三四五六日'[y]});
          end = index;
        } else delete cell.dataset.point;
        if (cell.dataset.level !== String(level)) cell.dataset.level = level;
      }
    });
    grid.nextElementSibling.innerHTML = months.map(month => {
      const x = weeks.findIndex(w=>w.to.slice(0,7) === month);
      return `<span class="activity-month" style="--col:${x}">${Number(month.slice(5))}月</span>`;
    }).join('');
    bindGrid(grid, points, end);
    const last = points.get(end);
    const fallback = shownEnd !== current && mode !== 'total'
      ? {date:'区间合计',value:plot.hasCoverage ? plot.total : undefined,incomplete:plot.partial}
      : {...last,anchor:undefined,date:daily() ? '今天' : last.date};
    return { section, points, fallback, name, format };
  }

  function draw(motion = '') {
    const combined = metric === 'both';
    const keys = combined ? ['focus','token','together'] : [metric];
    trigger.querySelector('span').textContent = metrics[metric].name;
    for (const button of items) button.setAttribute('aria-checked', String(metric === button.dataset.metric));
    for (const button of root.querySelectorAll('[data-view]'))
      button.setAttribute('aria-pressed', String(mode === button.dataset.view));
    root.dataset.mode = mode;
    help.hidden = combined || !years.length;
    if (!years.length) return;
    const start = monthOffset(shownEnd,-5);
    const label = month => Number(month.slice(0,4)) + '年' + Number(month.slice(5)) + '月';
    $('.activity-range').textContent = label(start) + ' – ' + (start.slice(0,4) === shownEnd.slice(0,4) ? Number(shownEnd.slice(5)) + '月' : label(shownEnd));
    prev.disabled = [data.focusSince,data.togetherSince,data.tokenSince,data.firstTokenDay ?? data.tokenSince].every(d=>d.slice(0,7) >= start);
    next.disabled = home.hidden = shownEnd === current;
    charts.dataset.motion = motion;
    while (charts.childElementCount > keys.length) charts.lastElementChild.remove();
    plots = keys.map((key,i)=>chart(key, charts.children[i]));
    columns = charts.querySelector('.activity-grid').childElementCount;
    fit();
    display(hover ?? selected);
    if (motion === 'metric' || motion === 'prev' || motion === 'next') {
      for (const animation of charts.getAnimations()) animation.cancel();
      const offset = motion === 'metric' ? 0 : motion === 'prev' ? -16 : 16;
      animate(charts, [{opacity:.25,translate:offset+'px 0'}, {opacity:1,translate:'0 0'}], offset ? 240 : 180);
    }
  }
  async function load(target = shownEnd, motion = '') {
    const id = ++ticket;
    const month = today().slice(0,7);
    if (!target || (target === current && !motion) || target > month) target = month;
    const first = Number(monthOffset(target,-5).slice(0,4)), last = Number(target.slice(0,4));
    if (!years.length) status.textContent = '正在读取活动记录…';
    try {
      const result = await Promise.all((first === last ? [last] : [first,last]).map(y=>api('/activity?year='+y)));
      if (signal.aborted || id !== ticket) return;
      if (target !== shownEnd) selected = hover = undefined;
      if (!shownEnd) motion = 'enter';
      status.classList.remove('bad');
      status.textContent = '';
      current = month; shownEnd = target; years = result; data = result.at(-1);
      draw(motion);
    } catch (error) {
      if (signal.aborted || id !== ticket) return;
      status.classList.add('bad');
      status.textContent = error.message?.includes('接口不存在') ? '当前后台不支持活动统计。请等任务结束后重启后台。' : '活动记录暂时无法读取。';
    }
  }
  root.onclick = event => {
    const button = event.target.closest('button');
    if (button?.dataset.shift) {
      const delta = Number(button.dataset.shift);
      const target = monthOffset(shownEnd,delta);
      void load(target > current ? current : target, delta < 0 ? 'prev' : 'next');
    } else if (button === home) void load(today().slice(0,7),'next');
    else if (button?.dataset.metric) {
      metric = button.dataset.metric;
      menu.hidePopover();
      trigger.focus({ preventScroll: true });
      draw('metric');
      refreshTimer();
      if (metric === 'together' || metric === 'both') void load();
    } else if (button?.dataset.view && mode !== button.dataset.view) {
      selected = hover = undefined;
      mode = button.dataset.view;
      draw('mode');
    }
  };
  const refreshTimer = () => {
    clearInterval(interval);
    if (!document.hidden && (focus.active() || metric === 'together' || metric === 'both'))
      interval = setInterval(() => void load(), 60000);
  };
  const visibility = () => { refreshTimer(); if (!document.hidden) void load(); };
  document.addEventListener('visibilitychange', visibility);
  const off = focus.subscribe(() => { refreshTimer(); void load(); });
  const offMidnight = atMidnight(() => void load());
  signal.addEventListener('abort', () => {
    clearInterval(interval); off(); offMidnight();
    document.removeEventListener('visibilitychange', visibility);
  }, { once: true });
  draw();
  refreshTimer();
  void load();
}
