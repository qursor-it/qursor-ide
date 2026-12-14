; The installer's half of the migration (ADR-0156 §4), included by
; apps/desktop/src-tauri/windows/hooks.nsh. Needs dist\migrate-to-locus.exe,
; which build.mjs makes before the bundle is built.
;
; NSIS variables used from Tauri's installer.nsi: $UpdateMode (set by /UPDATE;
; while it is 1 the Start-menu and desktop shortcuts are not created).

; Resolved here: inside a macro, __FILEDIR__ is the folder of the file that inserts it.
!define MIGRATOR_EXE "${__FILEDIR__}\dist\migrate-to-locus.exe"
; The earlier install's default folder; one chosen by hand is in its registry key.
!define EARLIER_INSTALL_DIR "$LOCALAPPDATA\qursor-ide"
!define EARLIER_KEY "Software\Qursor\qursor-ide"

; 1 once the migrator exited 0 or 11, which is when the earlier install may go.
Var EarlierMigrated

!macro MIGRATE_TO_LOCUS_PREINSTALL
  StrCpy $EarlierMigrated 0
  InitPluginsDir
  File "/oname=$PLUGINSDIR\migrate-to-locus.exe" "${MIGRATOR_EXE}"
  ; The earlier app may still be exiting when an update launches this installer.
  nsExec::ExecToLog '"$PLUGINSDIR\migrate-to-locus.exe" --wait-secs 60'
  Pop $0
  ; Strings, not numbers: nsExec answers "error" or "timeout" when it cannot run.
  ${If} $0 == "0"
  ${OrIf} $0 == "11"
    StrCpy $EarlierMigrated 1
  ${ElseIf} $0 == "30"
    MessageBox MB_OK|MB_ICONSTOP "Close Qursor IDE, and quit it from its tray icon if one is shown, then run this installer again. Nothing was changed.$\r$\n$\r$\nThe log at $LOCALAPPDATA\it.qursor.locus\migrate-to-locus.log names what is still running." /SD IDOK
    RMDir "$INSTDIR"
    Abort
  ${ElseIf} $0 != "10"
  ${AndIf} $0 != "20"
    MessageBox MB_OK|MB_ICONSTOP "Locus could not move your data from the earlier app (code $0). Nothing was changed and the earlier app still works.$\r$\n$\r$\nThe log is at $LOCALAPPDATA\it.qursor.locus\migrate-to-locus.log" /SD IDOK
    ; Only when empty: the template created it before this hook ran.
    RMDir "$INSTDIR"
    Abort
  ${EndIf}
  ; A first install that arrives as an update (from the earlier app's updater)
  ; still gets its shortcuts; a later Locus update keeps the user's choice.
  ReadRegStr $1 SHCTX "${UNINSTKEY}" "UninstallString"
  ${If} $UpdateMode == 1
  ${AndIf} $1 == ""
    StrCpy $UpdateMode 0
  ${EndIf}
!macroend

!macro MIGRATE_TO_LOCUS_POSTINSTALL
  ReadRegStr $2 HKCU "${EARLIER_KEY}" ""
  ${If} $2 == ""
    StrCpy $2 "${EARLIER_INSTALL_DIR}"
  ${EndIf}
  ${If} $EarlierMigrated == 1
  ${AndIf} "$INSTDIR" != "$2"
  ${AndIf} ${FileExists} "$2\uninstall.exe"
    ; In place (`_?=`, so ExecWait waits) and silent (`/S`, so its data is kept).
    ExecWait '"$2\uninstall.exe" /S _?=$2' $1
    ; A failed uninstall keeps its uninstaller and keys, so it can be run again.
    ${If} $1 == 0
      Delete "$2\uninstall.exe"
      ; Only when empty: anything else in there is not ours to delete.
      RMDir "$2"
      Delete "$SMPROGRAMS\qursor-ide.lnk"
      Delete "$DESKTOP\qursor-ide.lnk"
      DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\qursor-ide"
      DeleteRegKey HKCU "${EARLIER_KEY}"
    ${Else}
      DetailPrint "The earlier install's uninstaller exited $1; it was left in $2"
    ${EndIf}
  ${EndIf}
!macroend
