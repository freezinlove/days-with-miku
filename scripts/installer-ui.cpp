#define NOMINMAX
#include <windows.h>
#include <commctrl.h>
#include <gdiplus.h>
#include <algorithm>
#include <cmath>
#include <memory>
#include <string>

using namespace Gdiplus;
using std::wstring;

namespace {
struct Entry { Entry *next; wchar_t text[1]; };
wstring pop(Entry **stack) {
    auto entry = *stack;
    if (!entry) return {};
    *stack = entry->next;
    wstring value(entry->text);
    GlobalFree(entry);
    return value;
}

enum Control { Location = 5010, Action, Minimize, Close };
enum Step { Directory, Installing, Complete, Failed };
constexpr UINT_PTR refresh = 5015;
constexpr ARGB cream = 0xfffffaf0, mint = 0xffa6e8e4, ink = 0xff0d3440;
HWND wizard, source;
ULONG_PTR token;
Step step = Directory;
bool updating = false;
std::unique_ptr<Bitmap> background;
float scale;
const wchar_t* phase = L"正在准备安装…";
ULONGLONG installStarted, lastSecond;
const wchar_t* lastPhase;
wstring version, required, directory, appFolder;
HWND hovered;
// Installer DIPs, matching --hit-min, --radius-control and --space-1.
constexpr float captionSize = 32, captionRadius = 8, captionGap = 4;
constexpr float captionRight = 960 - 16 - captionSize;

int pixels(float value) { return int(std::round(value * scale)); }
HWND control(int id) { return GetDlgItem(wizard, id); }

void label(Graphics &graphics, const wstring &value, RectF rect, float size, ARGB color,
           bool bold = false, StringAlignment alignment = StringAlignmentNear) {
    Font font(L"Microsoft YaHei UI", size, bold ? FontStyleBold : FontStyleRegular, UnitPixel);
    SolidBrush brush(color);
    StringFormat format;
    format.SetAlignment(alignment);
    format.SetLineAlignment(StringAlignmentCenter);
    format.SetFormatFlags(StringFormatFlagsNoWrap);
    format.SetTrimming(StringTrimmingEllipsisPath);
    graphics.DrawString(value.c_str(), -1, &font, rect, &format, &brush);
}

void rounded(Graphics &graphics, RectF rect, float radius, ARGB color) {
    GraphicsPath path;
    const float corner = 2 * radius;
    path.AddArc(rect.X, rect.Y, corner, corner, 180, 90);
    path.AddArc(rect.GetRight() - corner, rect.Y, corner, corner, 270, 90);
    path.AddArc(rect.GetRight() - corner, rect.GetBottom() - corner, corner, corner, 0, 90);
    path.AddArc(rect.X, rect.GetBottom() - corner, corner, corner, 90, 90);
    path.CloseFigure();
    SolidBrush brush(color);
    graphics.FillPath(&brush, &path);
}

void paint(Graphics &graphics, int id, bool hot, bool pressed) {
    graphics.DrawImage(background.get(), 0, 0, 960, 500);
    graphics.SetSmoothingMode(SmoothingModeAntiAlias);
    graphics.SetTextRenderingHint(TextRenderingHintAntiAliasGridFit);
    Pen line(ink, 2);
    line.SetLineCap(LineCapRound, LineCapRound, DashCapRound);
    if (id == Minimize || id == Close) {
        // Center both glyphs on their own physical button, including at fractional DPI.
        graphics.ResetTransform();
        graphics.SetPixelOffsetMode(PixelOffsetModeHalf);
        const float unit = pixels(captionSize) / captionSize;
        graphics.ScaleTransform(unit, unit);
        const float mid = captionSize / 2;
        const bool disabled = id == Close && step == Installing;
        rounded(graphics, { 0, 0, captionSize, captionSize }, captionRadius, 0xf5f9ffff);
        if (!disabled && (hot || pressed))
            rounded(graphics, { 0, 0, captionSize, captionSize }, captionRadius,
                    pressed ? 0x353b3327 : 0x1a3b3327);
        if (disabled) line.SetColor(0x590d3440);
        if (id == Minimize) graphics.DrawLine(&line, mid-6, mid, mid+6, mid);
        else {
            graphics.DrawLine(&line, mid-6, mid-6, mid+6, mid+6);
            graphics.DrawLine(&line, mid-6, mid+6, mid+6, mid-6);
        }
    } else if (id == Action) {
        rounded(graphics, { 701, 401, 211, 59 }, 14, pressed ? 0xff84cdc9 : hot ? 0xffc3f3eb : mint);
        const wchar_t *caption = step == Directory ? L"开始安装" : step == Failed ? L"关闭" : L"启动应用";
        label(graphics, caption, { 708, 401, 149, 59 }, 20, ink, true, StringAlignmentCenter);
        if (step != Failed) {
            graphics.DrawLine(&line, 854, 431, 871, 431);
            graphics.DrawLine(&line, 864, 424, 871, 431);
            graphics.DrawLine(&line, 864, 438, 871, 431);
        }
    } else if (id == Location) {
        line.SetColor(mint);
        line.SetWidth(1.5f);
        Point folder[] = {{50,448},{50,435},{56,435},{59,438},{65,438},{65,441},{53,441},{50,448},{64,448},{67,441},{64,441}};
        graphics.DrawLines(&line, folder, ARRAYSIZE(folder));
        label(graphics, directory, { 76, 423, 517, 36 }, 16, cream);
        label(graphics, L"更改", { 600, 423, 65, 36 }, 16, hot ? cream : mint, false, StringAlignmentFar);
        line.SetWidth(1);
        line.SetColor(hot ? mint : 0x77b4dad9);
        graphics.DrawLine(&line, 48, 461, 661, 461);
    } else if (step == Directory) {
        label(graphics, L"安装位置", { 46, 396, 78, 26 }, 15, cream, true);
        label(graphics, L"│   所需空间 " + required, { 116, 396, 460, 26 }, 14, 0xffc4d4dd);
    } else if (step == Installing) {
        // NSIS reports script steps, not bytes extracted by nsisunz.
        const auto elapsed = GetTickCount64() - installStarted;
        wchar_t clock[40]{};
        swprintf_s(clock, L"已用时 %02llu:%02llu", elapsed / 60000, elapsed / 1000 % 60);
        label(graphics, phase,
              { 46, 406, 600, 32 }, 18, cream);
        label(graphics, clock,
              { 680, 406, 235, 32 }, 17, mint, true, StringAlignmentFar);
        rounded(graphics, { 48, 455, 864, 7 }, 3.5f, 0x38e3fcff);
        const float offset = 352.f * (1 - std::cos(float(elapsed % 4400) * 6.283185f / 4400));
        rounded(graphics, { 48 + offset, 455, 160, 7 }, 3.5f, mint);
    } else if (step == Complete) {
        line.SetColor(mint);
        graphics.DrawEllipse(&line, 49, 418, 25, 25);
        graphics.DrawLine(&line, 55, 431, 60, 436);
        graphics.DrawLine(&line, 60, 436, 68, 426);
        label(graphics, L"安装完成", { 85, 407, 450, 46 }, 21, cream);
    } else {
        label(graphics, L"安装未完成，请检查目录权限和剩余空间。", { 46, 407, 630, 46 }, 17, cream);
    }
}

void render(HDC target, RECT area, int id = 0, UINT state = 0) {
    const int width = area.right - area.left, height = area.bottom - area.top;
    Bitmap buffer(width, height, PixelFormat32bppPARGB);
    Graphics graphics(&buffer);
    graphics.TranslateTransform(float(-area.left), float(-area.top));
    graphics.ScaleTransform(scale, scale);
    const bool keyboardFocus = (state & ODS_FOCUS) && !(state & ODS_NOFOCUSRECT);
    paint(graphics, id, hovered == control(id) || keyboardFocus, (state & ODS_SELECTED) != 0);
    Graphics output(target);
    output.DrawImage(&buffer, 0, id ? 0 : area.top, width, height);
}

void syncDirectory() {
    // Update the actual NSIS edit control so it validates the same path we display.
    wstring path(GetWindowTextLengthW(source) + 1, L'\0');
    path.resize(GetWindowTextW(source, path.data(), int(path.size())));
    if (path.empty() || path == directory) return;
    directory = path;
    while (!directory.empty() && directory.back() == L'\\') directory.pop_back();
    const auto leaf = directory.substr(directory.find_last_of(L'\\') + 1);
    if (_wcsicmp(leaf.c_str(), appFolder.c_str()) != 0) directory += L"\\" + appFolder;
    if (path != directory) SetWindowTextW(source, directory.c_str());
    SetWindowTextW(control(Location), (L"更改安装位置 " + directory).c_str());
    InvalidateRect(control(Location), nullptr, FALSE);
}

void syncProgress() {
    if (step != Installing) return;
    if (IsWindowEnabled(control(IDCANCEL))) {
        KillTimer(wizard, refresh);
        step = Failed;
        SetWindowTextW(control(Action), L"关闭");
        ShowWindow(control(Action), SW_SHOW);
        EnableWindow(control(Close), TRUE);
    }
    const auto second = (GetTickCount64() - installStarted) / 1000;
    const bool refreshText = step != Installing || phase != lastPhase || lastSecond != second;
    lastPhase = phase;
    lastSecond = second;
    RECT bottom{0, pixels(refreshText ? 390.f : 453.f), pixels(960), pixels(refreshText ? 500.f : 464.f)};
    InvalidateRect(wizard, &bottom, FALSE);
}

void cancel() {
    if (step == Complete) {
        SendMessageW(source, BM_SETCHECK, BST_UNCHECKED, 0);
        PostMessageW(control(IDOK), BM_CLICK, 0, 0);
    } else if (step != Installing) PostMessageW(control(IDCANCEL), BM_CLICK, 0, 0);
}

void setHover(HWND next) {
    if (hovered == next) return;
    if (hovered) InvalidateRect(hovered, nullptr, FALSE);
    hovered = next;
    if (next) InvalidateRect(next, nullptr, FALSE);
}

LRESULT CALLBACK buttonProc(HWND button, UINT message, WPARAM key, LPARAM arg, UINT_PTR, DWORD_PTR) {
    if (message == WM_LBUTTONDOWN)
        SendMessageW(wizard, WM_CHANGEUISTATE, MAKEWPARAM(UIS_SET, UISF_HIDEFOCUS), 0);
    // Owner-drawn buttons must handle Enter themselves, independent of NSIS's hidden default.
    if (message == WM_GETDLGCODE && key == VK_RETURN) return DLGC_BUTTON | DLGC_WANTMESSAGE;
    if (message == WM_KEYDOWN && key == VK_RETURN) {
        if (!(arg & (1L << 30)) && GetFocus() == button) SendMessageW(button, BM_CLICK, 0, 0);
        return 0;
    }
    if (message == WM_MOUSEMOVE) {
        const POINT point{ short(LOWORD(arg)), short(HIWORD(arg)) };
        RECT bounds{};
        GetClientRect(button, &bounds);
        if (!PtInRect(&bounds, point)) setHover(nullptr);
        else if (hovered != button) {
            TRACKMOUSEEVENT track{ sizeof(track), TME_LEAVE, button, 0 };
            if (TrackMouseEvent(&track)) setHover(button);
        }
    } else if ((message == WM_MOUSELEAVE || message == WM_CANCELMODE) && hovered == button) {
        setHover(nullptr);
    } else if (message == WM_SETCURSOR) {
        SetCursor(LoadCursor(nullptr, IDC_HAND));
        return TRUE;
    }
    return DefSubclassProc(button, message, key, arg);
}

LRESULT CALLBACK hostProc(HWND window, UINT message, WPARAM key, LPARAM arg, UINT_PTR, DWORD_PTR) {
    switch (message) {
    case WM_APP + 1: phase = updating ? L"正在完成更新…" : L"正在完成安装…"; return 0;
    case WM_APP + 2: phase = updating ? L"正在更新程序文件…" : L"正在解压并写入程序文件…"; return 0;
    case WM_APP + 3: updating = true; phase = L"正在准备更新…"; return 0;
    case WM_MOUSEMOVE: setHover(nullptr); break;
    case WM_ACTIVATE:
        if (LOWORD(key) == WA_INACTIVE) setHover(nullptr);
        break;
    case WM_ERASEBKGND: return TRUE;
    case WM_PAINT: {
        PAINTSTRUCT paintInfo{};
        const HDC target = BeginPaint(window, &paintInfo);
        RECT area{};
        GetClientRect(window, &area);
        if (paintInfo.rcPaint.top >= pixels(390)) {
            area.top = paintInfo.rcPaint.top;
            area.bottom = paintInfo.rcPaint.bottom;
        }
        if (!IsIconic(window)) render(target, area);
        EndPaint(window, &paintInfo);
        return 0;
    }
    case WM_DRAWITEM:
        if (key >= Location && key <= Close) {
            auto item = reinterpret_cast<DRAWITEMSTRUCT*>(arg);
            RECT area{};
            GetWindowRect(item->hwndItem, &area);
            MapWindowPoints(nullptr, window, reinterpret_cast<POINT*>(&area), 2);
            render(item->hDC, area, int(key), item->itemState);
            return TRUE;
        }
        break;
    case WM_LBUTTONDOWN:
        SendMessageW(window, WM_NCLBUTTONDOWN, HTCAPTION, 0);
        return 0;
    case WM_TIMER:
        if (key == refresh) { syncProgress(); return 0; }
        break;
    case WM_CLOSE:
        cancel();
        return 0;
    case WM_COMMAND:
        if (HIWORD(key) != BN_CLICKED) break;
        switch (LOWORD(key)) {
        case IDOK:
            // Only the visible Start button can advance the directory page.
            if (step == Directory) return 0;
            break;
        case Minimize: setHover(nullptr); ShowWindow(window, SW_MINIMIZE); return 0;
        case Close: cancel(); return 0;
        case Location:
            if (step == Directory) {
                SendMessageW(GetDlgItem(GetParent(source), 1001), BM_CLICK, 0, 0);
                syncDirectory();
            }
            return 0;
        case Action:
            if (step == Directory) {
                if (IsWindowEnabled(control(IDOK)))
                    return DefSubclassProc(window, WM_COMMAND, MAKEWPARAM(IDOK, BN_CLICKED), LPARAM(control(IDOK)));
                MessageBoxW(window, L"请检查安装位置和剩余空间。", L"Days with Miku", MB_ICONWARNING);
            } else if (step == Complete) PostMessageW(control(IDOK), BM_CLICK, 0, 0);
            else if (step == Failed) cancel();
            return 0;
        }
        break;
    case WM_NCDESTROY:
        KillTimer(window, refresh);
        RemoveWindowSubclass(window, hostProc, 1);
        background.reset();
        GdiplusShutdown(token);
        break;
    }
    return DefSubclassProc(window, message, key, arg);
}

void button(int id, const wchar_t *title, float left, float top, float width, float height) {
    HWND handle = CreateWindowW(L"BUTTON", title, WS_CHILD | WS_TABSTOP | BS_OWNERDRAW,
        pixels(left), pixels(top), pixels(width), pixels(height), wizard, HMENU(INT_PTR(id)), nullptr, nullptr);
    SetWindowSubclass(handle, buttonProc, 1, 0);
}
}

extern "C" __declspec(dllexport) void __cdecl Init(HWND parent, int, wchar_t*, Entry **stack, void*) {
    const auto coverPath = pop(stack);
    version = L"v" + pop(stack);
    const auto size = pop(stack);
    appFolder = pop(stack);
    wchar_t space[48]{};
    swprintf_s(space, L"%.1f MB", _wtof(size.c_str()) / 1024);
    required = space;
    GdiplusStartupInput startup;
    if (GdiplusStartup(&token, &startup, nullptr) != Ok) return;
    Bitmap cover(coverPath.c_str());
    if (cover.GetLastStatus() != Ok) return;
    wizard = parent;
    MONITORINFO monitor{sizeof(monitor)};
    GetMonitorInfoW(MonitorFromWindow(parent, MONITOR_DEFAULTTONEAREST), &monitor);
    const RECT area = monitor.rcWork;
    const int width = area.right - area.left, height = area.bottom - area.top;
    scale = std::min({ GetDpiForWindow(parent) / 96.f, (width-36) / 960.f, (height-36) / 500.f });
    background = std::make_unique<Bitmap>(pixels(960), pixels(500), PixelFormat32bppPARGB);
    Graphics image(background.get());
    image.Clear(Color(0xff0b2234));
    image.ScaleTransform(scale, scale);
    image.SetInterpolationMode(InterpolationModeHighQualityBicubic);
    image.SetSmoothingMode(SmoothingModeNone);
    image.SetTextRenderingHint(TextRenderingHintAntiAliasGridFit);
    image.DrawImage(&cover, 0, 0, 960, 420);
    LinearGradientBrush fade(PointF(0, 272), PointF(0, 419), Color(0x000b2234), Color(0xff0b2234));
    fade.SetWrapMode(WrapModeTileFlipXY);
    image.FillRectangle(&fade, 0, 272, 960, 147);
    SolidBrush base(0xff0b2234);
    image.FillRectangle(&base, 0, 419, 960, 81);
    LinearGradientBrush shade(PointF(0, 330), PointF(0, 501), Color(0x00041220), Color(0x85041220));
    shade.SetWrapMode(WrapModeTileFlipXY);
    image.FillRectangle(&shade, 0, 330, 960, 170);
    image.SetSmoothingMode(SmoothingModeAntiAlias);
    label(image, version, { 43, 24, 300, 30 }, 14, 0xc7d7eaed, true);
    SetWindowLongW(parent, GWL_STYLE, (GetWindowLongW(parent, GWL_STYLE) & ~(WS_CAPTION | WS_THICKFRAME)) | WS_MINIMIZEBOX | WS_CLIPCHILDREN);
    SetWindowPos(parent, nullptr, area.left + (width - pixels(960))/2, area.top + (height - pixels(500))/2,
        pixels(960), pixels(500), SWP_NOZORDER | SWP_FRAMECHANGED);
    SetWindowRgn(parent, CreateRoundRectRgn(0, 0, pixels(960)+1, pixels(500)+1, pixels(39), pixels(39)), TRUE);
    SetWindowSubclass(parent, hostProc, 1, 0);
    button(Location, L"更改安装位置", 44, 423, 624, 42);
    button(Action, L"开始安装", 698, 397, 218, 68);
    button(Minimize, L"最小化", captionRight - captionSize - captionGap, 16, captionSize, captionSize);
    button(Close, L"关闭", captionRight, 16, captionSize, captionSize);
}

extern "C" __declspec(dllexport) void __cdecl Page(HWND, int, wchar_t*, Entry **stack, void*) {
    step = Step(_wtoi(pop(stack).c_str()));
    source = HWND(INT_PTR(_wtoi(pop(stack).c_str())));
    if (!wizard) return;
    setHover(nullptr);
    for (HWND child = GetWindow(wizard, GW_CHILD); child; child = GetWindow(child, GW_HWNDNEXT)) {
        const int id = GetDlgCtrlID(child);
        if (id < Location || id > Close) {
            SetWindowRgn(child, CreateRectRgn(0,0,0,0), FALSE);
            ShowWindow(child, SW_HIDE);
        }
    }
    if (step == Directory) syncDirectory();
    ShowWindow(control(Location), step == Directory ? SW_SHOW : SW_HIDE);
    SetWindowTextW(control(Action), step == Complete ? L"启动应用" : L"开始安装");
    ShowWindow(control(Action), step == Installing ? SW_HIDE : SW_SHOW);
    ShowWindow(control(Minimize), SW_SHOW);
    ShowWindow(control(Close), SW_SHOW);
    EnableWindow(control(Close), step != Installing);
    if (step == Installing) {
        installStarted = GetTickCount64();
        SetTimer(wizard, refresh, 16, nullptr);
    }
    else KillTimer(wizard, refresh);
    SendMessageW(wizard, WM_CHANGEUISTATE, MAKEWPARAM(UIS_SET, UISF_HIDEFOCUS), 0);
    SetFocus(control(step == Installing ? Minimize : Action));
    RedrawWindow(wizard, nullptr, nullptr, RDW_INVALIDATE | RDW_ALLCHILDREN);
}
