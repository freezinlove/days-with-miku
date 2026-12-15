// Shared look for the CRT games: the radio's phosphor palette. Each game module exports
// { id, name, help, create() } and create() returns
// { update(dt, input) (input: { down: Set, pressed: Set } of KeyboardEvent.code), draw(ctx, w, h),
//   done: boolean, score: number }.
export const ink = '#a8bdb6', dim = '#6f8a8a', frame = '#46616a', accent = '#c98a6a', bg = '#18212b', glow = '#dfeae6';
export const font = (px, weight = 400) => `${weight} ${px}px "Cascadia Mono",Consolas,"Noto Sans SC","Microsoft YaHei",monospace`;
export const any = (input, ...codes) => codes.some(code => input.pressed.has(code));
