; NSIS installer hooks for the Windows bundle (tauri.windows.conf.json).

; migrate-to-locus: the one-time migration of an earlier install (ADR-0156).
!include "${__FILEDIR__}\..\..\..\..\tools\migrate-to-locus\installer.nsh"

; locus-core.exe runs beside the app (bundle.externalBin) and is locked while
; it runs. The app stops it before its own update relaunch; one still running
; from this install (an update applied as the app exits) is stopped here, and
; its job object takes its terminals with it. Only this install's binary:
; another build's core has another path.
!macro LOCUS_STOP_INSTALLED_CORE
  nsExec::ExecToLog 'powershell -NoProfile -NonInteractive -Command "Get-Process locus-core -ErrorAction SilentlyContinue | Where-Object { $$_.Path -eq $\'$INSTDIR\locus-core.exe$\' } | Stop-Process -Force"'
  Pop $0
  Sleep 500
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro LOCUS_STOP_INSTALLED_CORE
  ; migrate-to-locus:
  !insertmacro MIGRATE_TO_LOCUS_PREINSTALL
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; migrate-to-locus:
  !insertmacro MIGRATE_TO_LOCUS_POSTINSTALL
!macroend
