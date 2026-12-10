"""Rebuild the embedded session engine from the pinned upstream Lite release."""

import argparse
import hashlib
import io
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import urllib.request
import zipfile


VERSION = "0.2.3"
UPSTREAM = "https://github.com/Misyuk-T/splitsession"
ARCHIVE_HASH = "56914cac384bd98fc26064bca1eac6f4b032b5ff9fddd4dda5e5a6120e4e580d"
OUTPUT = Path(__file__).resolve().parents[1] / "DepartmentContainers" / "engine"
PATCHES = {
    "background.js": {
        # The app owns the entry point, toolbar and all extension-page messages.
        "Mi(t,i),vn(n),ut(r,t.log),globalThis.facet=i,globalThis.facetMenuClick=n.handleMenuClick":
            "Mi(t,i),vn(n),globalThis.DupDepartmentSessionEngine=i",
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
        # The profile-wide service-worker sweep is outside the department feature.
        "load(e){return this.enabled=e,this.active}":
            "load(e){return this.enabled=!1,this.active}",
    },
    "chunks/core-tBpcFk9z.js": {
        # A pyramid is the only visible glyph. The rest is the invisible restore marker.
        "function Yt(e,t,n=!1){return Jt(n)+e+Kt(t)}":
            "function Yt(e,t,n=!1){return `▲`+Kt(t)}",
        "function Zt(e,t){return Jt(t)+e.replace(Xt,``)}":
            "function Zt(e,t){const n=tn(e);return n?`▲`+Kt(n):e}",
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
        subprocess.run(
            [str(args.esbuild.resolve()), "background.js", "--bundle", "--format=iife", "--target=chrome119",
             "--legal-comments=inline", "--banner:js=// Generated from SplitSession Lite v0.2.3 (MIT).",
             f"--outfile={OUTPUT / 'worker.js'}"],
            cwd=root, check=True,
        )
        for entry in ("beacon.js", "shim.js", "rules/defaults.json"):
            (OUTPUT / Path(entry).name).write_bytes((root / entry).read_bytes())


if __name__ == "__main__":
    main()
