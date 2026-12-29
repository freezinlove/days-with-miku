@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0.." || exit /b 1
:again
call npm run --silent web:check
goto choice
:visual
call npm run --silent web:check -- --visual
:choice
echo.
choice /c RVQ /n /m "按 R 再测，V 加测图片和截图，Q 退出。"
if errorlevel 3 goto done
if errorlevel 2 goto visual
if errorlevel 1 goto again
:done
popd
