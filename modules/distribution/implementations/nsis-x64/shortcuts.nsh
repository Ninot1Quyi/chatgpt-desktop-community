!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "Win\COM.nsh"

; Read the raw target without resolving or launching a link. If COM cannot
; read it, the caller treats the link as belonging to a different program.
!macro ReadShortcut file
  StrCpy $3 ""
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("${file}",0).r2'
      ${If} $2 = 0
        ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,4).r2'
        ${If} $2 != 0
          StrCpy $3 ""
        ${EndIf}
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
!macroend

; Windows can expand an 8.3 directory name when saving a shortcut. Expand
; the existing parent, since the executable may already have been removed.
!macro ReadShortcutTargets file target
  !insertmacro ReadShortcut "${file}"
  StrCpy $4 "${target}"
  ${If} $3 != ""
  ${AndIf} $3 != $4
    ${GetParent} "$4" $5
    ${GetFileName} "$4" $6
    System::Call 'kernel32::GetLongPathNameW(w r5, w .r7, i ${NSIS_MAX_STRLEN}) i.r8'
    ${If} $8 > 0
    ${AndIf} $8 < ${NSIS_MAX_STRLEN}
      StrCpy $4 "$7\$6"
    ${EndIf}
  ${EndIf}
!macroend

!macro RemoveOwnedShortcut file target
  ${If} ${FileExists} "${file}"
    !insertmacro ReadShortcutTargets "${file}" "${target}"
    ${If} $3 == $4
      Delete "${file}"
    ${EndIf}
  ${EndIf}
!macroend

!macro InstallShortcut base target
  ${IfNot} ${FileExists} "${base}.lnk"
    CreateShortCut "${base}.lnk" "${target}"
  ${EndIf}
  !insertmacro ReadShortcutTargets "${base}.lnk" "${target}"
  ${If} $3 == $4
    !insertmacro RemoveOwnedShortcut "${base} (Rust).lnk" "${target}"
  ${ElseIfNot} ${FileExists} "${base} (Rust).lnk"
    CreateShortCut "${base} (Rust).lnk" "${target}"
  ${EndIf}
!macroend

!macro UninstallShortcut base target
  !insertmacro RemoveOwnedShortcut "${base}.lnk" "${target}"
  !insertmacro RemoveOwnedShortcut "${base} (Rust).lnk" "${target}"
!macroend
