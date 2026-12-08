// One recording for the standalone preview and the room display.
export const powershellRecording = (() => {
  const sessions = [
    {
      "command": "Get-ChildItem .\\scene, .\\scripts -File | ft LastWriteTime, Length, FullName",
      "lines": [
        "",
        "LastWriteTime       Length FullName",
        "-------------       ------ --------",
        "2026/11/26 23:30:03    801 C:\\dev\\DaysWithMiku\\scene\\index.html",
        "2026/11/26 23:05:01   9050 C:\\dev\\DaysWithMiku\\scene\\materials.js",
        "2026/11/26 21:30:45    217 C:\\dev\\DaysWithMiku\\scene\\message-response.json",
        "2026/11/26 21:21:36    297 C:\\dev\\DaysWithMiku\\scene\\night-lighting.js",
        "2026/11/26 23:29:18   9224 C:\\dev\\DaysWithMiku\\scene\\powershell-recording.js",
        "2026/11/26 17:09:53    902 C:\\dev\\DaysWithMiku\\scene\\scene.css",
        "2026/11/26 23:30:03   4502 C:\\dev\\DaysWithMiku\\scene\\terminal-screen.js",
        "2026/11/26 23:30:03   8818 C:\\dev\\DaysWithMiku\\scene\\viewer.js",
        "2026/11/26 23:05:30   5085 C:\\dev\\DaysWithMiku\\scripts\\build-scene-assets.py",
        "2026/11/18 19:05:08   3418 C:\\dev\\DaysWithMiku\\scripts\\check-boundaries.mjs",
        "2026/11/26 21:36:48   4547 C:\\dev\\DaysWithMiku\\scripts\\check-three-motion.mjs",
        "2026/11/26 23:27:41  13544 C:\\dev\\DaysWithMiku\\scripts\\export-three-scene.py",
        "2026/11/26 21:39:44   2078 C:\\dev\\DaysWithMiku\\scripts\\scene-assets.mjs",
        "2026/11/26 21:25:58   1803 C:\\dev\\DaysWithMiku\\scripts\\scene-preview.mjs",
        ""
      ]
    },
    {
      "command": "rg -n -m 2 \"^export (async )?function\" src",
      "lines": [
        "src\\client.ts:6:export function connection(dataDir: string): ConnectionInfo {",
        "src\\client.ts:13:export function installSource(source: string): string {",
        "src\\companion\\index.ts:23:export function companionTools(work: WorkService): AppTool[] {",
        "src\\companion\\memory.ts:84:export function handoffInput(earlier: string, previousSummary?: string): string {",
        "src\\companion\\prompt.ts:14:export function loadCompanionPrompt(path: string): string {",
        "src\\companion\\prompt.ts:26:export function companionToolGuide(active: ReadonlySet<string>, tools: readonly {name: string; description: string}[]) {",
        "src\\config.ts:30:export function userDataDir(): string {",
        "src\\config.ts:38:export function defaultDataDir(root = userDataDir(), legacy = resolve(installationDir, '.miku')): string {",
        "src\\harness\\companion-context.ts:10:export function companionContext(companionPrompt: string | undefined, tools: AppTool[] | undefined, notes: () => string | undefined, outreach: () => string | undefined): ExtensionFactory {",
        "src\\harness\\companion-context.ts:36:export async function promptReview(session: AgentSession, conversation: string) {",
        "src\\harness\\models.ts:6:export function configureModel(runtime: ModelRuntime, config: ModelConfig): void {",
        "src\\harness\\native.ts:5:export async function piNative() {",
        "src\\harness\\pi.ts:29:export function digestReviewInput(input: string) {",
        "src\\harness\\resources.ts:14:export function configurePiDirectory(dataDir: string): string {",
        "src\\preview.ts:15:export function updateRunPreview(current: RunPreview | undefined, event: {",
        "src\\server.ts:51:export async function startServer(config: AppConfig, factory: ExecutionFactory = new PiFactory(config)) {",
        "src\\skills\\candidates.ts:19:export function checkedFile(path: string): string {",
        "src\\skills\\candidates.ts:32:export function contents(path: string): string | null {",
        "src\\skills\\checks.ts:6:export async function checkScripts(changes: SkillChange[], requireValidSyntax = false): Promise<string[]> {",
        "src\\skills\\hermes.ts:29:export function patchSkill(text: string, old: string, replacement: string, all: boolean) {",
        "src\\skills\\hermes.ts:41:export async function scanChanges(changes: SkillChange[], keyNames: string[] = []) {",
        "src\\terminal\\index.ts:77:export async function openTerminal(options: TerminalOptions) {",
        "src\\terminal\\schedules.ts:7:export async function showSchedules(dataDir: string, view: TerminalView, select: (id: string) => void,",
        "src\\terminal\\session-controls.ts:5:export async function login(dataDir: string, view: TerminalView, disposed: () => boolean, logout = false) {",
        "src\\terminal\\session-controls.ts:35:export async function thinking(dataDir: string, id: string, view: TerminalView) {",
        "src\\terminal\\skills.ts:7:export async function showSkills(dataDir: string, view: TerminalView, selected: string,",
        "src\\terminal\\state.ts:4:export function runLabel(run?: RunRecord): string {",
        "src\\work\\attention.ts:6:export function sessionActivity(session: SessionRecord, runs: RunRecord[]): string {",
        "src\\work\\attention.ts:11:export function attentionCandidates(sessions: SessionRecord[], runs: RunRecord[], now: number) {",
        "src\\work\\schedules.ts:14:export function nextSchedule(when: string, timezone: string, after: number): number | undefined {",
        "src\\work\\schedules.ts:26:export function prepareSchedule(input: ScheduleInput, now: number) {",
        "src\\workspace\\changes.ts:5:export function textContent(bytes: Buffer): string | undefined {",
        "src\\workspace\\changes.ts:20:export async function planChanges(files: Snapshots, root: string, changes: FileChange[]): Promise<FileChange[]> {",
        "src\\workspace\\git.ts:6:export async function git(cwd: string, args: string[]): Promise<string> {",
        "src\\workspace\\git.ts:16:export async function gitRoot(cwd: string): Promise<string | undefined> {",
        "src\\workspace\\index.ts:14:export function workspacePath(path: string): string {",
        "src\\workspace\\snapshots.ts:12:export function covered(path: string): boolean {",
        "src\\workspace\\snapshots.ts:17:export function validPath(path: string): void {"
      ]
    },
    {
      "command": "npm run check",
      "lines": [
        "",
        "> days-with-miku@0.1.0 check",
        "> tsc -p tsconfig.check.json && node scripts/check-boundaries.mjs",
        "",
        "Module boundaries checked (42 source files)."
      ]
    },
    {
      "command": "rg -n -m 2 \"^test\\(\" tests -g \"*.test.ts\"",
      "lines": [
        "tests\\boundaries.test.ts:8:test('module checks allow Pi presentation while rejecting execution SDK and backend leakage into clients', () => {",
        "tests\\config.test.ts:12:test('registering legacy data preserves configuration, session identity, cwd and history paths in place', async () => {",
        "tests\\config.test.ts:42:test('a fresh fixed location stays fixed; an unavailable registered directory never creates a new identity', () => {",
        "tests\\harness.test.ts:13:test('custom endpoints retain native model capabilities, siblings and protocol metadata; unknown models require a description', async () => {",
        "tests\\harness.test.ts:42:test('Pi preserves inherited instructions and image requests while reporting retries and tool errors to work', { timeout: 30000 }, async () => {",
        "tests\\memory.test.ts:15:test('the main context reads the current self and points to the latest notebook across months', () => {",
        "tests\\memory.test.ts:32:test('background review reads the complete interval and finishes alongside new input', async () => {",
        "tests\\parity.test.ts:70:test('same-scene CLI parity: native defaults and configured retries, HTTP stream idle failure', { timeout: 90000 }, async () => {",
        "tests\\parity.test.ts:99:test('same-scene CLI parity: tools, thinking, text/image attachments and explicit confirmation', { timeout: 30000 }, async () => {",
        "tests\\pi.test.ts:18:test('Pi catalog and session model selection change the real wire request while preserving history', { timeout: 30000 }, async () => {",
        "tests\\pi.test.ts:78:test('real Pi delegates, runs its write tool, isolates resources and restores its own transcript', { timeout: 30000 }, async () => {",
        "tests\\resources.test.ts:14:test('resource installation uses the backend and persists one shared Pi package registration', async () => {",
        "tests\\resources.test.ts:38:test('two real Pi workers share skills, extension code and MCP config while keeping runtime state separate', { timeout: 30000 }, async () => {",
        "tests\\scheduling.test.ts:11:test('ordinary history pages the latest three actual turns, preserving steering and keeping tool traces and partial replies opt-in', async () => {",
        "tests\\scheduling.test.ts:44:test('global FIFO admits workers, user sessions and follow-ups through one queue; main stays available', async () => {",
        "tests\\server.test.ts:9:test('HTTP worker creation validates attachments before accepting and persists them in the queue', async () => {",
        "tests\\server.test.ts:28:test('HTTP schedule management reaches the live backend timer and regular worker queue; attention controls stay in work', async () => {",
        "tests\\skills.test.ts:18:test('Hermes ordered operations, fresh reads, persistent diff/approval/undo, script checks and file conflicts', async () => {",
        "tests\\skills.test.ts:65:test('interrupted multi-file approval can be resumed after restart without overwriting intervening edits', async () => {",
        "tests\\terminal.test.ts:53:test('TUI exposes global masked login, per-session thinking/attachments/history and explicit extension replies over HTTP', async () => {",
        "tests\\terminal.test.ts:113:test('TUI manages schedules over HTTP, displays global waiting and offers attention controls without sending model prompts', async () => {",
        "tests\\work.test.ts:11:test('storage failure releases execution bookkeeping, blocks new work and preserves interruption on restart', async () => {",
        "tests\\work.test.ts:31:test('pending worker results are delivered after restart without unrelated user input; failed delivery retries without rerunning worker', async () => {",
        "tests\\workspace.test.ts:18:test('legacy checkpoint/apply preserves the source Git index, unrelated files and baseline files later ignored', async () => {",
        "tests\\workspace.test.ts:59:test('separate copies merge independent edits; undo/redo preserve later user and other-delivery edits, conflicts write nothing', async () => {"
      ]
    },
    {
      "command": "node --import tsx --test --test-reporter=spec tests/terminal.test.ts",
      "lines": [
        "(node:26284) ExperimentalWarning: SQLite is an experimental feature and might change at any time",
        "(Use `node --trace-warnings ...` to show where the warning was created)",
        "✔ TUI exposes global masked login, per-session thinking/attachments/history and explicit extension replies over HTTP (828.0216ms)",
        "✔ TUI manages schedules over HTTP, displays global waiting and offers attention controls without sending model prompts (168.6497ms)",
        "✔ TUI hides quiet attention and its internal prompt, but displays a useful final message (131.0836ms)",
        "✔ TUI + Pi: user steers before worker returns (2967.8194ms)",
        "✔ TUI + Pi: worker result is streaming when user steers (2726.2206ms)",
        "✔ worker reports reach main in full while TUI shows its reply and keeps the original report in task results (75.2646ms)",
        "✔ /model searches Pi-style choices, saves only the selected session and does not submit a prompt (134.6027ms)",
        "✔ stream previews agree with HTTP snapshots across truncation and reconnect; notices and drafts survive (376.0259ms)",
        "✔ Pi TUI keeps Chinese drafts while workers stream; lists, steering and stop target the selected worker (172.3324ms)",
        "✔ TUI opens an unnamed work session directly in a directory; a slow Pi title never delays work or overwrites a manual rename (1434.8531ms)",
        "✔ Pi TUI creates a worker through its list and resynchronizes on backend restart without replaying input (1039.5287ms)",
        "✔ TUI queues next-turn input, continues a returned worker and shows direct results through F5 (146.146ms)",
        "✔ TUI loads legacy records separately and preserves apply/undo without putting files into conversation snapshots (298.3851ms)",
        "✔ user can request review, inspect the actual skill diff, return to approve, and undo from the TUI (607.5623ms)",
        "ℹ tests 14",
        "ℹ suites 0",
        "ℹ pass 14",
        "ℹ fail 0",
        "ℹ cancelled 0",
        "ℹ skipped 0",
        "ℹ todo 0",
        "ℹ duration_ms 13137.0708"
      ]
    },
    {
      "command": "Get-ChildItem .\\animation\\actions -Filter *.blend | ft LastWriteTime, Length, FullName",
      "lines": [
        "",
        "LastWriteTime          Length FullName",
        "-------------          ------ --------",
        "2026/11/26 2:30:23    4829698 C:\\dev\\DaysWithMiku\\animation\\actions\\chin-rest.blend",
        "2026/11/26 2:30:41   12918693 C:\\dev\\DaysWithMiku\\animation\\actions\\fall-asleep.blend",
        "2026/11/26 2:30:37   11481101 C:\\dev\\DaysWithMiku\\animation\\actions\\handheld-dock.blend",
        "2026/11/26 19:35:32 141648543 C:\\dev\\DaysWithMiku\\animation\\actions\\handheld-message.blend",
        "2026/11/26 2:30:29    7761631 C:\\dev\\DaysWithMiku\\animation\\actions\\handheld-pickup.blend",
        "2026/11/26 19:27:30  40648863 C:\\dev\\DaysWithMiku\\animation\\actions\\handheld-play.blend",
        "2026/11/26 2:30:20    4943933 C:\\dev\\DaysWithMiku\\animation\\actions\\headphone-listen.blend",
        "2026/11/26 19:35:29 128438145 C:\\dev\\DaysWithMiku\\animation\\actions\\idle-message.blend",
        "2026/11/26 19:36:47    221066 C:\\dev\\DaysWithMiku\\animation\\actions\\message-bubble.blend",
        "2026/11/26 2:30:25   10358027 C:\\dev\\DaysWithMiku\\animation\\actions\\recline-and-yawn.blend",
        "2026/11/26 2:30:13   37720905 C:\\dev\\DaysWithMiku\\animation\\actions\\seated-idle.blend",
        "2026/11/26 2:30:45   46236996 C:\\dev\\DaysWithMiku\\animation\\actions\\sleep-breathing.blend",
        "2026/11/26 19:35:35 134679925 C:\\dev\\DaysWithMiku\\animation\\actions\\sleep-message.blend",
        "2026/11/26 2:30:10   11024957 C:\\dev\\DaysWithMiku\\animation\\actions\\startup-greeting.blend",
        "2026/11/26 21:24:10  18650653 C:\\dev\\DaysWithMiku\\animation\\actions\\typing.blend",
        "2026/11/26 2:30:50   12945709 C:\\dev\\DaysWithMiku\\animation\\actions\\wake-up.blend",
        ""
      ]
    },
    {
      "command": "Get-ChildItem .\\animation\\review-scenes -File | ft Length, FullName",
      "lines": [
        "",
        "   Length FullName",
        "   ------ --------",
        "145583086 C:\\dev\\DaysWithMiku\\animation\\review-scenes\\01-startup-greeting.blend",
        "105749738 C:\\dev\\DaysWithMiku\\animation\\review-scenes\\02-seated-idle.blend",
        " 98965436 C:\\dev\\DaysWithMiku\\animation\\review-scenes\\03-typing.blend",
        " 99538141 C:\\dev\\DaysWithMiku\\animation\\review-scenes\\04-headphone-listen.blend",
        " 99868446 C:\\dev\\DaysWithMiku\\animation\\review-scenes\\05-chin-rest.blend",
        "102680035 C:\\dev\\DaysWithMiku\\animation\\review-scenes\\06-recline-and-yawn.blend",
        "151195323 C:\\dev\\DaysWithMiku\\animation\\review-scenes\\07-handheld-sequence.blend",
        "216736265 C:\\dev\\DaysWithMiku\\animation\\review-scenes\\08-sleep-sequence.blend",
        "201711586 C:\\dev\\DaysWithMiku\\animation\\review-scenes\\09-idle-message.blend",
        "204759547 C:\\dev\\DaysWithMiku\\animation\\review-scenes\\10-handheld-message.blend",
        "206245823 C:\\dev\\DaysWithMiku\\animation\\review-scenes\\11-sleep-message.blend",
        ""
      ]
    },
    {
      "command": "npm run scene:check",
      "lines": [
        "",
        "> days-with-miku@0.1.0 scene:check",
        "> node scripts/check-three-motion.mjs",
        "",
        "Baked skin moves: 左马尾 · 连续截面 37",
        "Baked skin moves: 右马尾 · 连续截面 37",
        "Baked skin moves: 领带 · 连续截面 15",
        "Baked skin moves: 刘海 · 弯曲 04"
      ]
    },
    {
      "command": "Get-FileHash .\\scene\\*.js | ft Algorithm, Hash, Path -AutoSize",
      "lines": [
        "",
        "Algorithm Hash                                                             Path",
        "--------- ----                                                             ----",
        "SHA256    615CB03985B0FBD604CC10B7320FC199B865970B633902414EB20ED7791C767C C:\\dev\\DaysWithMiku\\scene\\materials.js",
        "SHA256    826B078361A0C1509B18D29BB4E8BD0B495C0E21CAAC68D283CFE9AEAAC8AFA4 C:\\dev\\DaysWithMiku\\scene\\night-lighting.…",
        "SHA256    16DCBD087E66B8473D036232CB57D1B5A4390386963B512DA42723BDAF9971DD C:\\dev\\DaysWithMiku\\scene\\powershell-reco…",
        "SHA256    82AB1C7CCE4A4C23296896C941F76FE7FD9D6C1D49BA3C4EFB9ADF68099D1590 C:\\dev\\DaysWithMiku\\scene\\terminal-screen…",
        "SHA256    3B20B83C071EA21DE56EC7396C3B6C7197436EC178A552BF5F7998E1A28AA77A C:\\dev\\DaysWithMiku\\scene\\viewer.js",
        ""
      ]
    }
  ];
  const promptText = 'PS C:\\dev\\DaysWithMiku> ';

  function commandParts(text) {
    const parts = [];
    let expectCommand = true;
    for (const token of text.split(/(\s+|\|)/).filter(Boolean)) {
      let color = '';
      if (token === '|') expectCommand = true;
      else if (token.trim()) {
        color = expectCommand ? 'cmd' : token.startsWith('-') ? 'param' : '';
        expectCommand = false;
      }
      parts.push([token, color]);
    }
    return parts;
  }

  function outputParts(line) {
    if (/^(✔|ℹ)/u.test(line)) return [[line[0], line[0] === '✔' ? 'ok' : 'info'], [line.slice(1), '']];
    return [[line, /^(LastWriteTime\s+Length|\s*Length\s+FullName|Algorithm\s+Hash|[- ]{5,}$)/.test(line) ? 'heading' : '']];
  }

  // Hold times in milliseconds. Command entry, process latency and output bursts have distinct rhythms.
  const events = [];
  for (const {command, lines} of sessions) {
    events.push({kind: 'prompt', hold: 440});
    for (let n = 1; n <= command.length; n++) {
      const key = command[n-1];
      const hold = (key === ' ' ? 80 : 25) + (n * 11 + key.charCodeAt(0)) % 25;
      events.push({kind: 'type', text: command.slice(0,n), hold});
    }
    events.push({kind: 'enter', hold: /^(npm|node) /.test(command) ? 620 : 200});
    for (let i = 0; i < lines.length; i++) {
      const hold = lines[i].startsWith('✔') ? 150 + i % 4 * 80 : 25 + i % 5 * 15;
      events.push({kind: 'line', text: lines[i], hold});
    }
  }
  return {sessions, events, promptText, commandParts, outputParts, fontSize:17, lineHeight:22};
})();
