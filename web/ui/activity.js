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

export function focusDuration(ms, precise = false) {
  const minutes = Math.floor(ms / 60000);
  const hours = Math.floor(minutes / 60);
  const seconds = precise ? (ms % 60000) / 1000 : Math.floor(ms / 1000);
  if (!minutes) return seconds + ' 秒';
  return [hours && hours + ' 小时', minutes % 60 && minutes % 60 + ' 分钟',
    precise && seconds && seconds + ' 秒'].filter(Boolean).join(' ');
}

const numbers = new Intl.NumberFormat('zh-CN');
const usage = tokens => numbers.format(tokens) + ' Token';
const dateLabel = key => Number(key.slice(5, 7)) + '月' + Number(key.slice(8)) + '日';
const compact = new Intl.NumberFormat('zh-CN', {notation:'compact', maximumFractionDigits:1});
const metrics = {
  focus: { name: '专注时间', icon: 'timer', value: 'focusMs', since: 'focusSince', format: focusDuration },
  token: { name: 'Token 活动', icon: 'box', value: 'tokens', since: 'tokenSince', format: usage },
  together: { name: '陪伴时长', icon: 'heart', value: 'togetherMs', since: 'togetherSince', format: focusDuration },
  both: { name: '同时显示', icon: 'grid' },
};
const views = [['day', '每天'], ['week', '每周'], ['total', '累计总量']];

// One physical-pixel pitch for both axes. The few spare pixels stay at
// the edges of the chart instead of widening individual rows and columns.
export function activityLayout(width, columns, ratio) {
  const pixels = Math.floor(width * ratio);
  const gapRatio = .22;
  // Cap the cell size in January, when only a few weeks have elapsed.
  const step = Math.max(4, Math.round(5 * ratio), Math.floor(pixels / (Math.max(columns, 26) - gapRatio)));
  const gap = Math.max(1, Math.round(step * gapRatio));
  return { step: step / ratio, side: (step - gap) / ratio, width: (columns * step - gap) / ratio };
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
    const days = entries.slice(i, i + 7), elapsed = days.filter(d => d && !d.future);
    if (!elapsed.length) break;
    const values = elapsed.filter(d => d.value !== undefined);
    const sum = values.reduce((sum, d) => sum + d.value, 0);
    const partial = elapsed.some(d => d.incomplete || d.value === undefined);
    total += sum;
    hasCoverage ||= values.length > 0;
    cumulativePartial ||= partial;
    weeks.push({ days, from: elapsed[0].key, to: elapsed.at(-1).key,
      current: elapsed.at(-1).key === data.today,
      incomplete: mode === 'total' ? cumulativePartial : partial,
      value: (mode === 'total' ? hasCoverage : values.length) ? (mode === 'total' ? total : sum) : undefined });
  }
  const positive = entries.filter(d => d?.value > 0).map(d => d.value).sort((a, b) => a - b);
  const thresholds = [.25, .5, .75].map(fraction => positive[Math.floor((positive.length - 1) * fraction)]);
  const max = Math.max(0, ...weeks.map(w => w.value ?? 0));
  const months = Number(weeks.at(-1)?.to.slice(5, 7) ?? 0);
  return { weeks, months, total, thresholds, max, hasCoverage, partial: cumulativePartial };
}

function summary(key, { total, hasCoverage }, description, named = false) {
  const { name, format } = metrics[key];
  const value = hasCoverage ? format(total).replace(/([\d,]+) (\S+)/g, (_, number, unit) =>
    `<span class="activity-quantity"><strong>${number}</strong> <span>${unit}</span></span>`) : '暂无记录';
  return (named ? '<span class="activity-summary-name">' + name + '</span>' : '') +
    '<span class="activity-total">' + value + '</span>' + helpIcon(name + '统计说明', description);
}

export function activityCalendar(root, { api, focus, signal }) {
  let year = new Date().getFullYear(), metric = 'focus', mode = 'day', data, ticket = 0, interval;
  const selections = new Map();
  root.innerHTML = `<div class="activity-controls">
    <button type="button" class="activity-metric" popovertarget="activity-metrics" aria-haspopup="dialog" aria-expanded="false">
      <span>专注时间</span>${icon('back')}
    </button>
    <div id="activity-metrics" class="menu activity-metric-menu" popover role="dialog" aria-label="活动日历">
      <div role="menu" aria-label="统计指标">
      ${Object.entries(metrics).map(([key, item]) => `<button type="button" data-metric="${key}" role="menuitemradio" aria-checked="false" tabindex="-1">
        ${icon(item.icon)}<span>${item.name}</span>${icon('check')}
      </button>`).join('')}
      </div>
      <div class="activity-overview">
        <div class="activity-summary"></div>
        <div class="activity-year">
          <button class="ib" type="button" data-year="-1" aria-label="上一年">${icon('back')}</button><span></span>
          <button class="ib" type="button" data-year="1" aria-label="下一年">${icon('back')}</button>
        </div>
      </div>
    </div>
    <div class="activity-modes" role="group" aria-label="统计视图">
      ${views.map(([key, label]) => `<button type="button" data-view="${key}" aria-pressed="false">${label}</button>`).join('')}
    </div>
  </div>
  <p class="from activity-status" role="status"></p>
  <div class="activity-charts"></div>
  <div class="activity-tooltip" popover="manual" role="tooltip"></div>`;
  const $ = selector => root.querySelector(selector);
  const status = $('.activity-status'), charts = $('.activity-charts'), tip = $('.activity-tooltip');
  const overview = $('.activity-summary'), trigger = $('.activity-metric'), menu = $('.activity-metric-menu');
  function metricDescription(key, plot) {
    const partial = plot.partial ? '仅统计已记录的日期。' : '';
    if (key === 'focus') return '专注记录自 ' + data.focusSince + ' 起。只统计番茄钟内实际经过的专注时间。' + partial;
    if (key === 'token') return 'Token 记录自 ' + data.tokenSince + ' 起。仅包含可核实的用量，实际费用以服务商账单为准。';
    let recent = '';
    if (year === Number(data.today.slice(0, 4))) {
      const month = data.today.slice(0,7);
      const ms = Object.entries(data.days).reduce((sum, [day, row]) => sum + (day.startsWith(month) ? row.togetherMs ?? 0 : 0), 0);
      recent = '今天 ' + focusDuration(data.days[data.today]?.togetherMs ?? 0) + '，本月 ' + focusDuration(ms) +
        '，今年 ' + focusDuration(plot.total) + '。';
    }
    return recent + '自 ' + data.togetherSince + ' 起统计。房间或 fufu 可见时计入陪伴，重叠只算一次。' + partial;
  }
  const items = [...menu.querySelectorAll('[data-metric]')];
  let tipAnchor, columns = 0;
  function hideTip() {
    tipAnchor?.classList.remove('highlight');
    tipAnchor = undefined;
    tip.hidePopover();
  }
  function positionTip() {
    if (!tipAnchor?.isConnected) return;
    const box = tipAnchor.getBoundingClientRect();
    const chart = tipAnchor.closest('.activity-grid-scroll').getBoundingClientRect();
    const panel = root.closest('.pg').getBoundingClientRect();
    if (box.right <= chart.left || box.left >= chart.right || box.top >= panel.bottom || box.bottom <= panel.top) return hideTip();
    const gap = 5, { width, height } = tip.getBoundingClientRect();
    const x = box.left + (box.width - width) / 2;
    tip.style.left = Math.round(Math.max(gap, Math.min(x, innerWidth - width - gap))) + 'px';
    tip.style.top = Math.round(box.top >= height + gap * 2 ? box.top - height - gap : box.bottom + gap) + 'px';
  }
  function fit() {
    if (!columns) return;
    const size = activityLayout(root.getBoundingClientRect().width, columns, devicePixelRatio);
    root.style.setProperty('--grid-step', size.step + 'px');
    root.style.setProperty('--cell-side', size.side + 'px');
    root.style.setProperty('--plot-width', size.width + 'px');
    positionTip();
  }
  const observer = new ResizeObserver(fit);
  observer.observe(root);
  signal.addEventListener('abort', () => observer.disconnect(), {once:true});
  root.closest('.pg').addEventListener('scroll', positionTip, { passive: true, signal });
  window.addEventListener('resize', fit, { signal });
  root.addEventListener('pointerleave', hideTip);
  root.addEventListener('focusout', event => { if (!root.contains(event.relatedTarget)) hideTip(); });
  menu.addEventListener('toggle', () => {
    const open = menu.matches(':popover-open');
    trigger.setAttribute('aria-expanded', String(open));
    if (open) {
      hideTip();
      items.find(button => button.dataset.metric === metric).focus({ preventScroll: true });
    }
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
  function chart(key, plot, showSummary) {
    const { name } = metrics[key];
    const { weeks, thresholds, max } = plot;
    const section = document.createElement('section');
    section.className = 'activity-chart ' + key;
    section.dataset.key = key;
    const heading = showSummary
      ? '<div class="activity-summary">' + summary(key, plot, metricDescription(key, plot), true) + '</div>' : '';
    section.innerHTML = `${heading}<div class="activity-grid-scroll">
      <div class="activity-grid" tabindex="0" role="group" aria-label="${name}，使用方向键查看详情"></div>
      <div class="activity-months" aria-hidden="true">${Array.from({ length:plot.months }, (_,i)=>'<span class="activity-month">'+(i+1)+'月</span>').join('')}</div>
    </div>`;
    const grid = section.querySelector('.activity-grid');
    const viewport = section.querySelector('.activity-grid-scroll');
    viewport.addEventListener('scroll', () => {
      for (const other of charts.querySelectorAll('.activity-grid-scroll')) {
        if (other.scrollLeft !== viewport.scrollLeft) other.scrollLeft = viewport.scrollLeft;
      }
      positionTip();
    }, { passive: true });
    viewport.addEventListener('pointerleave', hideTip);
    const points = new Map();
    const daily = mode === 'day';
    function description(row) {
      if (row.future) return '未来日期';
      if (row.value === undefined) return '未记录';
      const value = key === 'token' ? compact.format(row.value) + ' 个 Token'
        : focusDuration(Math.floor(row.value / 1000) * 1000, true);
      return row.incomplete ? value + '（部分记录）' : value;
    }
    function showPoint([anchor, date, value]) {
      tipAnchor?.classList.remove('highlight');
      tipAnchor = anchor;
      anchor.classList.add('highlight');
      tip.textContent = date + '\n' + value;
      grid.setAttribute('aria-label', name + '，' + date + '，' + value);
      if (!tip.matches(':popover-open')) tip.showPopover();
      positionTip();
    }
    let selected = selections.get(key) ?? [];
    function select(x, y, reveal = false) {
      const point = points.get(x * 7 + y);
      if (!point) return;
      grid.querySelector('.current')?.classList.remove('current');
      selected = [x, y];
      selections.set(key, selected);
      point[0].classList.add('current');
      if (reveal) point[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
      showPoint(point);
    }
    function bind(anchor, x, y, date, row) {
      const point = [anchor, date, description(row)];
      points.set(x * 7 + y, point);
      anchor.onpointerenter = () => showPoint(point);
      anchor.onpointerleave = () => { if (tipAnchor === anchor) hideTip(); };
      anchor.onclick = () => select(x, y);
    }
    weeks.forEach((w, x) => {
      const column = document.createElement('div');
      column.className = 'activity-column';
      column.style.setProperty('--col', x);
      grid.append(column);
      const height = w.value > 0 ? Math.max(1, Math.ceil(7 * w.value / max)) : 0;
      if (!daily) {
        const week = year + '年' + dateLabel(w.from) + '起的一周';
        bind(column, x, 6, mode === 'total' ? '累计至 ' + week : week, w);
      }
      for (let y = 0; y < 7; y++) {
        const row = daily ? w.days[y] : w;
        const cell = document.createElement('span');
        cell.className = 'activity-cell';
        cell.style.setProperty('--row', y);
        column.append(cell);
        if (!row) { cell.dataset.level = 'blank'; continue; }
        if (row.future) cell.dataset.level = 'future';
        else if (row.value === undefined) cell.dataset.level = 'missing';
        else if (!daily) cell.dataset.level = y >= 7 - height ? 4 : 0;
        else cell.dataset.level = row.value > 0 ? 1 + thresholds.filter(t => row.value > t).length : 0;
        if (daily) bind(cell, x, y, dateLabel(row.key), row);
      }
    });
    if (selected.length) points.get(selected[0] * 7 + selected[1])?.[0].classList.add('current');
    grid.onfocus = () => {
      if (selected.length) return select(...selected);
      const today = weeks.findIndex(w => w.current);
      const x = today < 0 ? columns - 1 : today;
      select(x, mode === 'day' ? Math.max(0, weeks[x].days.findLastIndex(d => d && !d.future)) : 6, true);
    };
    grid.onkeydown = event => {
      if (event.key === 'Escape' && tip.matches(':popover-open')) { event.stopPropagation(); hideTip(); return; }
      const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!move || !selected.length) return;
      event.preventDefault();
      const [x, y] = selected;
      const step = mode === 'day' && move[1] ? move[1] : 7 * move[0];
      let next = x * 7 + y + step;
      while (step && next >= 0 && next < columns * 7 && !points.has(next)) next += step;
      if (step && next >= 0 && next < columns * 7) select(Math.floor(next / 7), next % 7, true);
    };
    return section;
  }
  function draw(resetScroll = false) {
    hideTip();
    $('.activity-year span').textContent = year + ' 年';
    $('[data-year="1"]').disabled = year >= new Date().getFullYear();
    $('[data-year="-1"]').disabled = year <= 1;
    trigger.querySelector('span').textContent = metrics[metric].name + (year === new Date().getFullYear() ? '' : ' · ' + year);
    for (const button of items) button.setAttribute('aria-checked', String(metric === button.dataset.metric));
    for (const button of root.querySelectorAll('[data-view]'))
      button.setAttribute('aria-pressed', String(mode === button.dataset.view));
    const ready = data?.year === year;
    if (!ready) {
      overview.replaceChildren();
      charts.replaceChildren();
      return;
    }
    const combined = metric === 'both';
    const keys = combined ? ['focus','token','together'] : [metric];
    const plot = activityWeeks(data, keys[0], mode);
    columns = plot.weeks.length;
    fit();
    const lifetime = combined || (metric === 'together' && year === Number(data.today.slice(0, 4)));
    if (lifetime) {
      overview.innerHTML = '<span class="activity-together">累计相伴 ' + focusDuration(data.togetherTotalMs) + '</span>' +
        (combined ? '' : helpIcon('陪伴时长统计说明', metricDescription(metric, plot)));
    } else {
      overview.innerHTML = summary(metric, plot, metricDescription(metric, plot));
    }
    const position = charts.querySelector('.activity-grid-scroll')?.scrollLeft ?? 0;
    const chartFocused = charts.querySelector('.activity-grid:focus')?.closest('.activity-chart').dataset.key;
    charts.replaceChildren(...keys.map((key, index) =>
      chart(key, index ? activityWeeks(data, key, mode) : plot, combined)));
    const viewports = charts.querySelectorAll('.activity-grid-scroll');
    for (const view of viewports) view.scrollLeft = resetScroll ? view.scrollWidth : position;
    if (chartFocused) charts.querySelector('.' + chartFocused + ' .activity-grid')?.focus({ preventScroll: true });
  }
  async function load(resetScroll = false) {
    const id = ++ticket, selectedYear = year;
    if (!data || data.year !== year) { status.classList.remove('bad'); status.textContent = '正在读取活动记录…'; }
    try {
      const result = await api('/activity?year=' + selectedYear);
      if (signal.aborted || id !== ticket) return;
      status.textContent = '';
      status.classList.remove('bad');
      data = result;
      draw(resetScroll);
    } catch (error) {
      if (signal.aborted || id !== ticket) return;
      status.classList.add('bad');
      status.textContent = error.message?.includes('接口不存在')
        ? '当前后台不支持活动统计。请等任务结束后重启后台。' : '活动记录暂时无法读取。';
    }
  }
  root.onclick = event => {
    const button = event.target.closest('button');
    if (button?.dataset.year) { selections.clear(); year += Number(button.dataset.year); draw(); void load(true); return; }
    if (button?.dataset.metric) {
      metric = button.dataset.metric;
      menu.hidePopover();
      trigger.focus({ preventScroll: true });
      draw();
      refreshTimer();
      if (metric === 'together' || metric === 'both') void load();
    } else if (button?.dataset.view && mode !== button.dataset.view) {
      selections.clear();
      mode = button.dataset.view;
      draw();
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
  void load(true);
}
