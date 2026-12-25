#!/bin/zsh
# usage: upd-F1.sh <name-fragment> <ranges> <status>
python3 - "$@" <<'P'
import sys
n,r,s=sys.argv[1:]
L=[l.rstrip("\n").split("\t") for l in open("reviewed-F1.tsv")]
for l in L:
  if n in l[0]: l[1],l[2]=r,s; l[3]=l[3].split(" (")[0]
open("reviewed-F1.tsv","w").writelines("\t".join(l)+"\n" for l in L)
P
