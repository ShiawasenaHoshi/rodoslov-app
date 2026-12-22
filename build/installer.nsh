; Adds Rodoslov to «Open with» for .atdb and leaves the default program as it is: usually that is Genery.
!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\Rodoslov.atdb" "" "Файл древа"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Rodoslov.atdb\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Rodoslov.atdb\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHELL_CONTEXT "Software\Classes\.atdb\OpenWithProgids" "Rodoslov.atdb" ""
!macroend

!macro customUnInstall
  DeleteRegKey SHELL_CONTEXT "Software\Classes\Rodoslov.atdb"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.atdb\OpenWithProgids" "Rodoslov.atdb"
!macroend
