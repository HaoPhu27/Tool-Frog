@echo off
cd /d "D:\Tool Frog"
git add HungryFrog_VisualEditor.html
git commit -m "Color picker: show color swatches in color dropdowns"
git push origin main
git log -1 --oneline
git status -sb
pause
