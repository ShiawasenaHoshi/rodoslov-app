# Signing the Windows installer

State on 2026-12-25: **not signed. SignPath Foundation declined the application of 2026-12-24**: too little public visibility so far, nothing else was named.
They look at stars, forks, contributors, articles and discussions elsewhere, and sustained activity, and invite to apply again once there is more of that. The workflow below is a draft: without the variables its signing job is skipped
and releases go out unsigned as before. It has never run against SignPath.

[SignPath Foundation](https://signpath.org/terms) signs open-source programs free of charge. The publisher Windows shows is «SignPath Foundation».
SmartScreen may still warn at first: a certificate does not remove the warning at once, reputation builds up.

## What they ask and where we stand

| Condition | State |
|---|---|
| OSI licence, no dual licensing | MIT |
| No proprietary parts | none; libraries are in THIRD_PARTY_NOTICES.md |
| Built from the public source in CI, on GitHub's machines | yes; but `assets/jxl.wasm` is committed prebuilt (libjxl, built by `tools/jxl/build.sh` from a pinned commit). They may ask to build it in CI |
| Already released, functions described | yes |
| «Code signing policy» on the home page and on download pages | README; a release text needs the line below |
| Privacy policy | PRIVACY.md |
| Uninstaller, no silent system changes | README, «Code signing policy» |
| MFA for GitHub and SignPath | on at GitHub; SignPath after acceptance |
| Product name and version in the signed file | «Родослов» and the version, checked in the 0.2.0 installer |
| Verifiable reputation | **no**, the reason for the refusal: public since 2026-12-22, no stars, a few downloads |

## After acceptance

1. Sign in to signpath.io with MFA. Follow their instructions to link the predefined `GitHub.com` build system to the project; they may ask for their GitHub App.
2. Artifact configuration (an artifact arrives as a zip, so the root is `zip-file`):

   ```xml
   <artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
     <parameters>
       <parameter name="version" required="true" />
     </parameters>
     <zip-file>
       <pe-file path="Rodoslov-Setup-${version}-x64.exe" product-name="Родослов" product-version="${version}">
         <authenticode-sign />
       </pe-file>
     </zip-file>
   </artifact-configuration>
   ```

3. In `rodoslov-app` on GitHub, Settings → Secrets and variables → Actions. Secret: `SIGNPATH_API_TOKEN`, a token of a submitter, typed in by the owner and kept nowhere else.
   Variables, with the values SignPath shows: `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_POLICY_SLUG`.
4. Try it on a version nobody is offered yet (a draft release).
5. README: replace «The Windows installer is not signed yet» and the SmartScreen advice in «Run». `docs/design/updates.md`: the installer can now be proved genuine.

## A release then

1. Draft release and tag, as now. Tests run, the installer is built and handed to SignPath.
2. The approver gets a request on signpath.io, checks that version and commit are the expected ones, and approves. The job waits 5 hours; after that, re-run it.
3. The job checks the signature and adds the signed installer to the draft. If signing fails or is refused, no Windows file is added.
4. The release text carries: `Free code signing provided by SignPath.io, certificate by SignPath Foundation. [Code signing policy](https://github.com/ShiawasenaHoshi/rodoslov-app#code-signing-policy)`
5. Publish the draft.

Only the downloaded installer is signed. `Rodoslov.exe` and the uninstaller inside it are not: NSIS files cannot be signed from outside, so that takes
a second request and a second approval per release (sign the unpacked app, then build the installer from it).

## Sources (read 2026-12-24)

[Terms](https://signpath.org/terms), [application](https://signpath.org/apply), [GitHub](https://docs.signpath.io/trusted-build-systems/github),
[artifact configuration](https://docs.signpath.io/artifact-configuration/syntax), [metadata restrictions](https://docs.signpath.io/artifact-configuration/reference)
