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

Var PortableUpdate
Var UpdateStage

Section
  SetShellVarContext current
  SetRegView 64
  StrCpy $PortableUpdate 0
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/PORTABLE" $1
  IfErrors check_parent
    ; A portable update can only target an existing copy. Never fall back to
    ; registering another installation when its original directory is missing.
    ClearErrors
    ${GetOptions} $0 "/UPDATE" $1
    IfErrors invalid_update
    ReadEnvStr $1 "COMMUNITY_PORTABLE_ROOT"
    IfErrors invalid_update
    StrCmp $1 "" invalid_update
    GetFullPathName $INSTDIR "$1"
    StrCmp $1 "$INSTDIR" 0 invalid_update
    IfFileExists "$INSTDIR\${APP_EXE}" 0 invalid_update
    StrCpy $PortableUpdate 1
  check_parent:
    ; The process owns the profile lock until shutdown completes. A rename
    ; alone does not guarantee the next launch can acquire that lock.
    ClearErrors
    ${GetOptions} $0 "/WAITPID=" $1
    IfErrors prepare
    System::Call 'kernel32::OpenProcess(i 0x00100000, i 0, i r1) p.r2'
    StrCmp $2 0 prepare
    System::Call 'kernel32::WaitForSingleObject(p r2, i 30000) i.r3'
    System::Call 'kernel32::CloseHandle(p r2)'
    StrCmp $3 0 prepare invalid_update
  invalid_update:
    SetErrorLevel 2
    Abort
  prepare:
    StrCpy $UpdateStage "$INSTDIR"
    ${If} $PortableUpdate = 1
      ; The portable directory can contain unrelated files. Stage in a new
      ; directory on the same volume and leave other executables alone.
      ClearErrors
      GetTempFileName $UpdateStage "$INSTDIR"
      IfErrors invalid_update
      Delete "$UpdateStage"
      CreateDirectory "$UpdateStage"
      IfErrors invalid_update
    ${EndIf}
  ClearErrors
  SetOutPath "$UpdateStage"
  IfErrors invalid_update
  File /oname=community-new.exe "${SOURCE}"
  IfErrors invalid_update
  SetOutPath "$INSTDIR"
  IfErrors invalid_update
  StrCpy $0 0
  wait_close:
    IfFileExists "$INSTDIR\${APP_EXE}" 0 move_new
    ClearErrors
    Delete "$UpdateStage\community-previous.exe"
    ClearErrors
    Rename "$INSTDIR\${APP_EXE}" "$UpdateStage\community-previous.exe"
    IfErrors 0 move_new
    Sleep 250
    IntOp $0 $0 + 1
    IntCmp $0 60 busy wait_close busy
  busy:
    Delete "$UpdateStage\community-new.exe"
    ${If} $PortableUpdate = 1
      RMDir "$UpdateStage"
    ${EndIf}
    MessageBox MB_ICONSTOP|MB_OK "Close ${PRODUCT_NAME} before installing this version." /SD IDOK
    SetErrorLevel 1
    Abort
  move_new:
    ClearErrors
    Rename "$UpdateStage\community-new.exe" "$INSTDIR\${APP_EXE}"
    IfErrors 0 installed
    ClearErrors
    Rename "$UpdateStage\community-previous.exe" "$INSTDIR\${APP_EXE}"
    IfErrors invalid_update
    ${If} $PortableUpdate = 1
      Delete "$UpdateStage\community-new.exe"
      RMDir "$UpdateStage"
    ${EndIf}
    SetErrorLevel 1
    Abort
  installed:
    ${If} $PortableUpdate = 1
      ClearErrors
      Exec '"$INSTDIR\${APP_EXE}" --after-update'
      IfErrors portable_rollback
      ; No uninstaller, registry entry or shortcuts for a portable copy.
      StrCpy $1 "$INSTDIR\${APP_EXE}.before-${VERSION}.bak"
      StrCpy $2 0
    choose_backup:
      IfFileExists "$1" 0 save_backup
      IntOp $2 $2 + 1
      StrCpy $1 "$INSTDIR\${APP_EXE}.before-${VERSION}.$2.bak"
      Goto choose_backup
    save_backup:
      Rename "$UpdateStage\community-previous.exe" "$1"
      RMDir "$UpdateStage"
      Goto done
    portable_rollback:
      ClearErrors
      Rename "$INSTDIR\${APP_EXE}" "$UpdateStage\community-new.exe"
      IfErrors invalid_update
      Rename "$UpdateStage\community-previous.exe" "$INSTDIR\${APP_EXE}"
      IfErrors invalid_update
      Delete "$UpdateStage\community-new.exe"
      RMDir "$UpdateStage"
      Exec '"$INSTDIR\${APP_EXE}"'
      Goto invalid_update
    ${EndIf}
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
    IfErrors 0 update_launch
    IfSilent done
    Exec '"$INSTDIR\${APP_EXE}"'
    Goto done
  update_launch:
    Exec '"$INSTDIR\${APP_EXE}" --after-update'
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
