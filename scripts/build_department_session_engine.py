"""Rebuild the embedded session engine from the pinned upstream Lite release."""

import argparse
import hashlib
import io
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import urllib.request
import zipfile


VERSION = "0.2.3"
UPSTREAM = "https://github.com/Misyuk-T/splitsession"
ARCHIVE_HASH = "56914cac384bd98fc26064bca1eac6f4b032b5ff9fddd4dda5e5a6120e4e580d"
OUTPUT = Path(__file__).resolve().parents[1] / "DepartmentContainers" / "engine"
SCOPE = "globalThis.DupDepartmentEngineScope"
PATCHES = {
    "background.js": {
        # The app owns the entry point, toolbar and all extension-page messages.
        "Mi(t,i),vn(n),ut(r,t.log),globalThis.facet=i,globalThis.facetMenuClick=n.handleMenuClick":
            "Mi(t,i),vn(n),globalThis.DupDepartmentSessionEngine=i,"
            "i.waitForGroups=async()=>{await n.ready;await n.groups.idle()}",
        "if(!o)return!1;c=Ti(n,String(e.method),e.args).then(e=>({ok:!0,value:e}),e=>({ok:!1,error:e instanceof Error?e.message:String(e)}))":
            "return!1",
        "`/held.html`": "`/department_container_entry.html`",
        "`/choose.html`": "`/department_container_entry.html`",
        "`shim.js`": "`DepartmentContainers/engine/shim.js`",
        "`beacon.js`": "`DepartmentContainers/engine/beacon.js`",
        "`facet_defaults`": "`pyramid_department_sessions`",
        # Keep the host extension's tab-scoped routing rules across worker starts.
        "this.orphanIds=t.map(e=>e.id)":
            "this.orphanIds=t.filter(e=>e.id<1000000000).map(e=>e.id)",
        # Priority 1 is the upstream restore gate. Leave priority 2 to app routing;
        # all higher upstream priorities move together so their relative order stays intact.
        "this.api.updateSessionRules({removeRuleIds:r,addRules:s})":
            "this.api.updateSessionRules({removeRuleIds:r,addRules:s.map(e=>e.priority>=2?{...e,priority:e.priority+1}:e)})",
        "l=a(s,c,r.name)": "l={ok:!0,name:r.name}",
        # Restore the container assignments without navigating open tabs on extension update.
        "handleInstalled(e){let t=this.installed(e);":
            "handleInstalled(e){this.resumingAfterUpdate=e===`update`;let t=this.installed(e);",
        "async load(e,t){this.enabled=t;":
            "async load(e,t,resumingAfterUpdate){this.enabled=t;",
        "if(!t){for(let e of a)this.cleared.add(e.id);return this.recomputeKeys(),!1}":
            "if(resumingAfterUpdate||!t){for(let e of a)this.cleared.add(e.id);"
            "return this.recomputeKeys(),resumingAfterUpdate&&this.persistSession(),!1}",
        "this.restore.load(n,this.settings.restoreTabs)":
            "this.restore.load(n,this.settings.restoreTabs,this.resumingAfterUpdate)",
        "await this.scripts.start().catch(K(this.log,`content-script registration failed`)),this.log":
            "await this.scripts.start().catch(K(this.log,`content-script registration failed`)),"
            "this.resumingAfterUpdate&&await this.restoreOnce(),this.log",
        ",await n.tabs.reload(r).catch(()=>{});e.log(`info`,`restored":
            ";e.log(`info`,`restored",
        # The profile-wide service-worker sweep is outside the department feature.
        "load(e){return this.enabled=e,this.active}":
            "load(e){return this.enabled=!1,this.active}",
        "setEnabled(e){if(e!==this.enabled){if(e)return this.turnOn();this.enabled=!1,await this.sw.setGuard(!1)}}":
            "setEnabled(){this.enabled=!1;await this.sw.setGuard(!1)}",
        "this.managed=new Set(Array.isArray(n)?n.filter(e=>typeof e==`string`):[])":
            f"this.managed=new Set(Array.isArray(n)?n.filter(e=>{SCOPE}.hosts.includes(e)):[])",
        "isManaged(e){return this.managed.has(T(o(e)))}":
            "isManaged(e){return this.managed.has(o(e))}",
        "return t.protocol!==`http:`&&t.protocol!==`https:`?null:{origin:t.origin,site:T(o(t.hostname))}":
            f"return {SCOPE}.accepts(t)?{{origin:t.origin,site:t.hostname}}:null",
        # Scope the listeners, script registration, and child/tab navigation independently.
        "var ji={urls:[`<all_urls>`]},$={urls:[`<all_urls>`],types:[`main_frame`,`sub_frame`]}":
            f"var ji={{urls:{SCOPE}.matches}},$={{urls:{SCOPE}.matches,types:[`main_frame`,`sub_frame`]}}",
        "js:[`DepartmentContainers/engine/beacon.js`],matches:[`<all_urls>`],runAt:`document_start`,allFrames:!0,matchOriginAsFallback:!0":
            f"js:[`DepartmentContainers/engine/beacon.js`],matches:{SCOPE}.matches,runAt:`document_start`,allFrames:!0,matchOriginAsFallback:!1",
        "js:[`DepartmentContainers/engine/shim.js`],matches:[`<all_urls>`],runAt:`document_start`,allFrames:!0,matchOriginAsFallback:!0":
            f"js:[`DepartmentContainers/engine/shim.js`],matches:{SCOPE}.matches,runAt:`document_start`,allFrames:!0,matchOriginAsFallback:!1",
        "js:[...t.js],matches:[...e]":
            f"js:[...t.js],matches:[...{SCOPE}.matches]",
        "id:e,matches:[...n]":
            f"id:e,matches:[...{SCOPE}.matches],matchOriginAsFallback:!1",
        "async inherit(e,t,n){let{tabs:r}=this.d;":
            f"async inherit(e,t,n){{if(n&&!n.startsWith(`about:blank#facet-`)&&!{SCOPE}.accepts(n))return;let{{tabs:r}}=this.d;",
        "if(e.frameId===0&&Ne(e.url)!==null)":
            f"if(e.frameId===0&&{SCOPE}.accepts(e.url)&&Ne(e.url)!==null)",
        "let t=this.d.tabs.get(e.tabId);e.frameId===0&&this.d.restore.tabCommitted":
            f"let t=this.d.tabs.get(e.tabId);if(t&&e.frameId===0&&/^https?:/i.test(e.url)&&!{SCOPE}.accepts(e.url)){{await this.d.assignments.unassign(e.tabId);t=void 0}}e.frameId===0&&this.d.restore.tabCommitted",
        "startsWith(`facet/`)&&!o":
            f"startsWith(`facet/`)&&!o&&{SCOPE}.accepts(i.url)",
        "targetUrlPatterns:[`http://*/*`,`https://*/*`]":
            f"targetUrlPatterns:{SCOPE}.matches,documentUrlPatterns:{SCOPE}.matches",
        "if(!x(e))throw new I(`only http(s) URLs can be opened in a container`)":
            f"if(!{SCOPE}.accepts(e))throw new I(`URL is outside Pyramid department containers`)",
    },
    "chunks/core-tBpcFk9z.js": {
        # Keep the existing container name and invisible restore marker.
        "function Yt(e,t,n=!1){return Jt(n)+e+Kt(t)}":
            r"function Yt(e,t,n=!1){const id=/^Пирамида \/ (\d+)$/.exec(e)?.[1];return (globalThis.DupDepartmentCatalog.departments[id]?.title??e)+Kt(t)}",
        "function Zt(e,t){return Jt(t)+e.replace(Xt,``)}":
            "function Zt(e,t){return e}",
        r"if(!e||!/^https?:\/\//i.test(e))return null;let t=e.indexOf(`#`)":
            f"if(!{SCOPE}.accepts(e))return null;let t=e.indexOf(`#`)",
        "function Fn(e){if(e.length>2048":
            f"function Fn(e){{if(!{SCOPE}.accepts(e)||e.length>2048",
        # Only exact Pyramid hosts receive the container's cookies or have browser cookies stripped.
        "s({priority:2,condition:c(),action:{type:`modifyHeaders`":
            f"for(const filter of {SCOPE}.requestFilters)s({{priority:2,condition:{{...c(),urlFilter:filter}},action:{{type:`modifyHeaders`",
        "for(let e of r.hosts(i))":
            f"for(let e of {SCOPE}.hosts)",
        "wide:t.filter(e=>!e.hostOnly),widePlain:n.filter(e=>!e.hostOnly),hasHostOnly:t.some(e=>e.hostOnly)":
            "wide:[],widePlain:[],hasHostOnly:!0",
        "condition:{...c(),urlFilter:F},action:{type:`redirect`":
            f"condition:{{...c(),urlFilter:F,initiatorDomains:{SCOPE}.hosts}},action:{{type:`redirect`",
    },
}


def patch_release(file, replacements):
    source = file.read_text(encoding="utf-8")
    for old, new in replacements.items():
        if source.count(old) != 1:
            raise ValueError(f"Unexpected upstream code in {file.name}: {old[:80]}")
        source = source.replace(old, new)
    file.write_text(source, encoding="utf-8", newline="")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, help="Local copy of the pinned Lite ZIP")
    parser.add_argument("--esbuild", required=True, type=Path, help="Path to the esbuild executable")
    args = parser.parse_args()
    if args.archive:
        archive = args.archive.read_bytes()
    else:
        url = f"{UPSTREAM}/releases/download/v{VERSION}/splitsession-lite-{VERSION}.zip"
        with urllib.request.urlopen(url, timeout=30) as response:
            archive = response.read()
    if hashlib.sha256(archive).hexdigest() != ARCHIVE_HASH:
        raise ValueError("Unexpected SplitSession Lite archive checksum")

    catalog_path = OUTPUT.parents[1] / "department_containers_catalog.js"
    catalog = catalog_path.read_text(encoding="utf-8")
    host_source = catalog.split("bases: Object.freeze({", 1)[1].split("})", 1)[0]
    hosts = [line.split("'")[1] for line in host_source.splitlines() if line.strip().startswith("'")]
    if not hosts:
        raise ValueError("No Pyramid hosts in department catalog")

    OUTPUT.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="pyramid-session-engine-") as directory:
        root = Path(directory)
        with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
            for entry in ("background.js", "beacon.js", "shim.js", "rules/defaults.json",
                          "chunks/_virtual_wxt-plugins-DBMiDRPA.js",
                          "chunks/protocol-DCIqHuFL.js", "chunks/core-tBpcFk9z.js", "chunks/sort-SbeAsQUz.js"):
                bundle.extract(entry, path=root)
        for entry, replacements in PATCHES.items():
            patch_release(root / entry, replacements)
        patch_release(root / "shim.js", {
            "n.protocol===`http:`||n.protocol===`https:`?n.href:null":
                f"n.protocol===`https:`&&!n.port&&({json.dumps(hosts)}).includes(n.hostname)?n.href:null",
        })
        subprocess.run(
            [str(args.esbuild.resolve()), "background.js", "--bundle", "--format=iife", "--target=chrome119",
             "--legal-comments=inline", "--banner:js=// Generated from SplitSession Lite v0.2.3 (MIT).",
             f"--outfile={OUTPUT / 'worker.js'}"],
            cwd=root, check=True,
        )
        for entry in ("beacon.js", "shim.js"):
            (OUTPUT / Path(entry).name).write_bytes((root / entry).read_bytes())
        rules = json.loads((root / "rules/defaults.json").read_text(encoding="utf-8"))
        for rule in rules:
            rule["condition"]["initiatorDomains"] = hosts
        (OUTPUT / "defaults.json").write_text(json.dumps(rules, indent=2) + "\n", encoding="utf-8", newline="")


if __name__ == "__main__":
    main()
