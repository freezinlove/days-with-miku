!ifndef BUILD_UNINSTALLER
  ManifestDPIAware true
  !define ROOM_UI "${__FILEDIR__}\..\.build-cache\installer"
  !addplugindir /x86-unicode "${ROOM_UI}"
  !define MUI_CUSTOMFUNCTION_GUIINIT RoomInit

  !macro customHeader
    Function RoomInit
      InitPluginsDir
      File "/oname=$PLUGINSDIR\cover.png" "${ROOM_UI}\cover.png"
      SectionGetSize 0 $0
      RoomSetup::Init /NOUNLOAD "$PLUGINSDIR\cover.png" "${VERSION}" "$0" "${APP_FILENAME}"
    FunctionEnd
    Function RoomDirectory
      RoomSetup::Page /NOUNLOAD "0" "$mui.DirectoryPage.Directory"
    FunctionEnd
    Function RoomProgress
      ${If} ${isUpdated}
        SendMessage $HWNDPARENT 0x8003 0 0
        SetAutoClose true
      ${EndIf}
      RoomSetup::Page /NOUNLOAD "1" "0"
    FunctionEnd
    Function RoomFinish
      RoomSetup::Page /NOUNLOAD "2" "$mui.FinishPage.Run"
    FunctionEnd
  !macroend

  # The (skipped) install mode page consumes SHOW if it is set in customWelcomePage.
  # Declare the directory page after that page, retaining builder's update and path checks.
  !undef allowToChangeInstallationDirectory
  !macro customPageAfterChangeDir
    !define allowToChangeInstallationDirectory
    !insertmacro skipPageIfUpdated
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW RoomDirectory
    !insertmacro MUI_PAGE_DIRECTORY

    # Silent installs and the native fallback can skip the cover's folder picker.
    Function RoomCheckDirectory
      StrCpy $0 $INSTDIR 1 -1
      ${While} $0 == "\"
        StrCpy $INSTDIR $INSTDIR -1
        StrCpy $0 $INSTDIR 1 -1
      ${EndWhile}
      ${GetFileName} "$INSTDIR" $0
      ${If} $0 != "${APP_FILENAME}"
        StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      ${EndIf}
      ${GetFileName} "$INSTDIR" $0
      ${If} $0 != "${APP_FILENAME}"
        MessageBox MB_ICONSTOP|MB_OK "安装路径太长，请选择更短的路径。" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
    FunctionEnd
    !define MUI_PAGE_CUSTOMFUNCTION_PRE RoomCheckDirectory
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW RoomProgress
  !macroend

  !macro customInit
    ${If} ${Silent}
      Call RoomCheckDirectory
    ${EndIf}
  !macroend

  !macro customFinishPage
    Function StartApp
      StrCpy $1 ""
      ${If} ${isUpdated}
        StrCpy $1 "--updated"
      ${EndIf}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd
    # v0.1.0 also passes --updated. Silent installs already handle --force-run.
    Function .onInstSuccess
      ${If} ${isUpdated}
      ${AndIfNot} ${Silent}
        Call StartApp
      ${EndIf}
    FunctionEnd
    !insertmacro skipPageIfUpdated
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION StartApp
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW RoomFinish
    !insertmacro MUI_PAGE_FINISH
  !macroend

  !macro customInstallMode
    StrCpy $isForceCurrentInstall "1"
  !macroend

  !macro customInstall
    IfSilent +2
    SendMessage $HWNDPARENT 0x8001 0 0
  !macroend
!endif

!macro customUnInstall
  # NSIS also runs the old uninstaller to replace an existing installation.
  ${IfNot} ${isUpdated}
    Push $0
    StrCpy $0 "$LOCALAPPDATA\${APP_PACKAGE_NAME}-updater"
    Delete "$0\installer.exe"
    Delete "$0\current.blockmap"
    Delete "$0\pending\*Days-with-Miku-Setup-*-x64.exe"
    Delete "$0\pending\current.blockmap"
    Delete "$0\pending\update-info.json"
    RMDir "$0\pending"
    RMDir "$0"
    ClearErrors
    Pop $0
  ${EndIf}
!macroend

!macro customCheckAppRunning
  Push $0
  Push $1
  StrCpy $1 40
  ${Do}
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $0
    ${If} $0 == 603
      ${ExitDo}
    ${EndIf}
    IntOp $1 $1 - 1
    ${If} $1 == 0
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "请右键点击系统托盘中的 Days with Miku 图标，选择「退出」后重试。旧版本可在设置中退出或关闭窗口。" /SD IDCANCEL IDRETRY +3
      SetErrorLevel 2
      Quit
      StrCpy $1 40
    ${EndIf}
    Sleep 250
  ${Loop}
  Pop $1
  Pop $0
  !ifndef BUILD_UNINSTALLER
    IfSilent +2
    SendMessage $HWNDPARENT 0x8002 0 0
  !endif
!macroend
