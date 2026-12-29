Unicode true
!include "FileFunc.nsh"
!include "shortcuts.nsh"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT_ID}.native"
Name "${PRODUCT_NAME}"
OutFile "${OUTPUT}"
Icon "${ICON_FILE}"
UninstallIcon "${ICON_FILE}"
VIProductVersion "${NUMERIC_VERSION}"
VIAddVersionKey "ProductName" "${PRODUCT_NAME}"
VIAddVersionKey "FileDescription" "${PRODUCT_NAME}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "ChatGPT Desktop Community contributors"
SetCompressor /SOLID lzma
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT_NAME} Native"
ShowInstDetails nevershow
AutoCloseWindow true
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section
  SetShellVarContext current
  SetRegView 64
  SetOutPath "$INSTDIR"
  File /oname=community-new.exe "${SOURCE}"
  StrCpy $0 0
  wait_close:
    IfFileExists "$INSTDIR\${APP_EXE}" 0 move_new
    ClearErrors
    Delete "$INSTDIR\community-previous.exe"
    ClearErrors
    Rename "$INSTDIR\${APP_EXE}" "$INSTDIR\community-previous.exe"
    IfErrors 0 move_new
    Sleep 250
    IntOp $0 $0 + 1
    IntCmp $0 60 busy wait_close busy
  busy:
    Delete "$INSTDIR\community-new.exe"
    MessageBox MB_ICONSTOP|MB_OK "Close ${PRODUCT_NAME} before installing this version." /SD IDOK
    SetErrorLevel 1
    Abort
  move_new:
    ClearErrors
    Rename "$INSTDIR\community-new.exe" "$INSTDIR\${APP_EXE}"
    IfErrors 0 installed
    Rename "$INSTDIR\community-previous.exe" "$INSTDIR\${APP_EXE}"
    SetErrorLevel 1
    Abort
  installed:
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "${PRODUCT_NAME}"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
    WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
    WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1
    !insertmacro InstallShortcut "$SMPROGRAMS\Uninstall ${PRODUCT_NAME}" "$INSTDIR\Uninstall.exe"
    !insertmacro InstallShortcut "$SMPROGRAMS\${PRODUCT_NAME}" "$INSTDIR\${APP_EXE}"
    !insertmacro InstallShortcut "$DESKTOP\${PRODUCT_NAME}" "$INSTDIR\${APP_EXE}"
    ${GetParameters} $0
    ClearErrors
    ${GetOptions} $0 "/UPDATE" $1
    IfErrors 0 launch
    IfSilent done
  launch:
    Exec '"$INSTDIR\${APP_EXE}"'
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  Delete "$INSTDIR\${APP_EXE}"
  IfFileExists "$INSTDIR\${APP_EXE}" 0 remove
    MessageBox MB_ICONSTOP|MB_OK "Close ${PRODUCT_NAME} before uninstalling." /SD IDOK
    SetErrorLevel 1
    Abort
  remove:
    Delete "$INSTDIR\community-previous.exe"
    Delete "$INSTDIR\Uninstall.exe"
    !insertmacro UninstallShortcut "$SMPROGRAMS\Uninstall ${PRODUCT_NAME}" "$INSTDIR\Uninstall.exe"
    !insertmacro UninstallShortcut "$SMPROGRAMS\${PRODUCT_NAME}" "$INSTDIR\${APP_EXE}"
    !insertmacro UninstallShortcut "$DESKTOP\${PRODUCT_NAME}" "$INSTDIR\${APP_EXE}"
    DeleteRegKey HKCU "${UNINSTALL}"
    RMDir "$INSTDIR"
SectionEnd
