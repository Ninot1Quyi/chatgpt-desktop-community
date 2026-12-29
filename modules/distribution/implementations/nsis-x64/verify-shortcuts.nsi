Unicode true
!include "shortcuts.nsh"
Name "Shortcut checks"
RequestExecutionLevel user
OutFile "${OUTPUT}"
SilentInstall silent
AutoCloseWindow true

; This probe only operates inside its private, temporary output folder.
!define BASE "$EXEDIR\Community 快捷方式"
!define APP "$EXEDIR\native.exe"
!define OLD "$EXEDIR\Previous install\native.exe"
!macro ExpectLink link expected failure
  !insertmacro ReadShortcutTargets "${link}" "${expected}"
  ${If} $3 != $4
    SetErrorLevel ${failure}
    Quit
  ${EndIf}
!macroend

Section
  SetOutPath "$EXEDIR"
  CreateDirectory "$EXEDIR\Previous install"
  CopyFiles /SILENT "$EXEPATH" "${APP}"
  CopyFiles /SILENT "$EXEPATH" "${OLD}"

  ; A runner may use an 8.3 temp directory even though COM saves a long path.
  ; Also exercise a short parent on machines whose temp path is already long.
  GetFullPathName /SHORT $R0 "$EXEDIR\Previous install"
  ${If} $R0 != ""
    !insertmacro InstallShortcut "${BASE} alias" "$R0\native.exe"
    !insertmacro ExpectLink "${BASE} alias.lnk" "${OLD}" 41
    ${If} ${FileExists} "${BASE} alias (Rust).lnk"
      SetErrorLevel 42
      Quit
    ${EndIf}
    !insertmacro UninstallShortcut "${BASE} alias" "$R0\native.exe"
    ${If} ${FileExists} "${BASE} alias.lnk"
      SetErrorLevel 43
      Quit
    ${EndIf}
  ${EndIf}

  ; Fresh install, repair and uninstall after the executable was removed.
  !insertmacro InstallShortcut "${BASE}" "${APP}"
  !insertmacro InstallShortcut "${BASE}" "${APP}"
  !insertmacro ExpectLink "${BASE}.lnk" "${APP}" 11
  ${If} ${FileExists} "${BASE} (Rust).lnk"
    SetErrorLevel 12
    Quit
  ${EndIf}
  Delete "${APP}"
  !insertmacro UninstallShortcut "${BASE}" "${APP}"
  ${If} ${FileExists} "${BASE}.lnk"
    SetErrorLevel 13
    Quit
  ${EndIf}

  ; An older app has the standard name. Keep it on install and uninstall.
  CopyFiles /SILENT "$EXEPATH" "${APP}"
  CreateShortCut "${BASE}.lnk" "${OLD}"
  !insertmacro InstallShortcut "${BASE}" "${APP}"
  !insertmacro ExpectLink "${BASE}.lnk" "${OLD}" 21
  !insertmacro ExpectLink "${BASE} (Rust).lnk" "${APP}" 22
  !insertmacro UninstallShortcut "${BASE}" "${APP}"
  !insertmacro ExpectLink "${BASE}.lnk" "${OLD}" 23
  ${If} ${FileExists} "${BASE} (Rust).lnk"
    SetErrorLevel 24
    Quit
  ${EndIf}

  ; Neither shortcut is ours. Leave both intact even on an explicit repair.
  CreateShortCut "${BASE} (Rust).lnk" "${OLD}"
  !insertmacro InstallShortcut "${BASE}" "${APP}"
  !insertmacro UninstallShortcut "${BASE}" "${APP}"
  !insertmacro ExpectLink "${BASE}.lnk" "${OLD}" 31
  !insertmacro ExpectLink "${BASE} (Rust).lnk" "${OLD}" 32
  SetErrorLevel 0
SectionEnd
