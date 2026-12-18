#!/bin/zsh
# Stops the print worker service and removes it from login items.
label="com.companionpiece.print-worker"
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null && echo "Print worker stopped." || echo "Print worker was not running."
rm -f "$HOME/Library/LaunchAgents/$label.plist"
