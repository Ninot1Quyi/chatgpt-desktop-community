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
!define OLD "$EXEDIR\previous.exe"
!macro ExpectLink link expected failure
  !insertmacro ReadShortcut "${link}"
  ${If} $3 != "${expected}"
    SetErrorLevel ${failure}
    Quit
  ${EndIf}
!macroend

Section
  SetOutPath "$EXEDIR"
  CopyFiles /SILENT "$EXEPATH" "${APP}"
  CopyFiles /SILENT "$EXEPATH" "${OLD}"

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
