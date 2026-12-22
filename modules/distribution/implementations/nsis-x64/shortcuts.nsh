!macro customInstall
  CreateShortCut "$SMPROGRAMS\Uninstall ChatGPT Desktop Community.lnk" "$INSTDIR\${UNINSTALL_FILENAME}" "/currentuser"
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\Uninstall ChatGPT Desktop Community.lnk"
!macroend
