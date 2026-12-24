#!/usr/bin/env python3
"""Builds server/catalog.json from the script behind https://sprints.zoho.com/apidoc.html.

The page is a webpack app: download js/apiDocument.<hash>.js (the hash is listed
in js/main.*.js) and run:  python3 -I build_catalog.py <that file> <catalog.json>
The file is only read as text, never executed.
"""
import json
import re
import sys
import urllib.parse

source = open(sys.argv[1], errors="replace").read()
# "Parameters" and "Example ..." are parts of an endpoint, not the start of the next one.
starts = [m for m in re.finditer(r'\{name:"([^"]{3,90})",(?:groupName:"[^"]*",)?desc:\[', source)
          if not m.group(1).startswith(("Parameters", "Example", "Request", "Response"))]
catalog, seen = [], {}
for index, match in enumerate(starts):
    end = starts[index + 1].start() if index + 1 < len(starts) else len(source)
    block = source[match.start():end]
    head = re.search(r'scope:"([^"]+)",method:"(?i:(GET|POST|PUT|PATCH|DELETE))",url:"([^"]+)"', block)
    if not head:
        continue
    scope, method, path = head.groups()
    method = method.upper()
    params, listed = [], set()
    for item in re.finditer(r'\{name:"([A-Za-z0-9_\[\]-]+)",type:"([^"]*)"(.*?)(?=\{name:"[A-Za-z0-9_\[\]-]+",type:"|class:"params"|$)', block, re.S):
        name, kind, rest = item.groups()
        if name not in listed:
            listed.add(name)
            params.append({"name": name, "type": kind, "required": "isrequired:" in rest})
    example = {}
    request = re.search(r'requrl:\{.*?url:"([^"]+)"', block, re.S)
    if request:
        query = urllib.parse.urlsplit(request.group(1)).query
        example.update(dict(urllib.parse.parse_qsl(query)))
    body = re.search(r'requrl:\{.*?params:\[(.*?)\]\}', block, re.S)
    if body:
        for quote, pair in re.findall(r'(["\'])((?:(?!\1).)*)\1', body.group(1)):
            key, sep, value = pair.partition("=")
            if sep:
                example[key] = value
    name = match.group(1).strip()
    slug = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")[:52]
    seen[slug] = seen.get(slug, 0) + 1
    if seen[slug] > 1:
        slug = f"{slug}_{seen[slug]}"
    catalog.append({"id": slug, "name": name, "method": method, "path": path, "scope": scope,
                    "params": params, "example": {k: v[:80] for k, v in example.items()}})
# The extension-data endpoints come from a template in the page, one set per entity.
for entity in ("project", "sprint", "item", "epic", "release", "timesheet", "meeting"):
    part = "" if entity == "project" else f"{'sprints' if entity == 'sprint' else entity}/{{{entity}Id}}/"
    path = "/team/{teamId}/projects/{projectId}/" + part + "extensions/{extensionId}/data"
    for verb, method, scope in (("Get", "GET", "READ"), ("Set", "PUT", "WRITE"), ("Update", "PATCH", "UPDATE"), ("Delete", "DELETE", "DELETE")):
        name = f"{verb} extension {entity} data"
        catalog.append({"id": re.sub(" ", "_", name.lower()), "name": name, "method": method, "path": path,
                        "scope": f"ZohoSprints.extensions.{scope}", "params": [], "example": {}, "json": method in ("PUT", "PATCH")})
with open(sys.argv[2], "w") as out:
    json.dump(catalog, out, indent=1)
print(len(catalog), "endpoints")
