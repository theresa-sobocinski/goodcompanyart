#!/bin/zsh
# Stops the print worker service, removes it from login items and deletes its runtime copy.
label="com.companionpiece.print-worker"
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null && echo "Print worker stopped." || echo "Print worker was not running."
rm -f "$HOME/Library/LaunchAgents/$label.plist"
rm -rf "$HOME/Library/Application Support/CompanionPiece/print-worker"
