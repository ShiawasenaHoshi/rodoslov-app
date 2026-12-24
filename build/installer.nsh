; .rodo is our own file type. For .atdb it adds Rodoslov to «Open with» and leaves the default program as it is: usually that is Genery.
!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\Rodoslov.atdb" "" "Файл древа"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Rodoslov.atdb\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Rodoslov.atdb\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHELL_CONTEXT "Software\Classes\.atdb\OpenWithProgids" "Rodoslov.atdb" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\Rodoslov.rodo" "" "Файл Родослова"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Rodoslov.rodo\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Rodoslov.rodo\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHELL_CONTEXT "Software\Classes\.rodo" "" "Rodoslov.rodo"
!macroend

!macro customUnInstall
  DeleteRegKey SHELL_CONTEXT "Software\Classes\Rodoslov.atdb"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.atdb\OpenWithProgids" "Rodoslov.atdb"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\Rodoslov.rodo"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\.rodo"
!macroend
