# Spike C: Microsoft Teams

Research date: **2026-12-02** · Issue #1 · Result: **application-hosted media bot no-go for now; Teams web goes through
the extension (#2); Graph callTranscript is a later post-meeting import. No proof of concept (no Azure spend approved).**

## 1. Application-hosted media bot (desk study)

| Topic | Finding | Status |
|---|---|---|
| Runtime | C# / .NET with the `Microsoft.Graph.Communications.Calls.Media` library. Production bots must run on a **Windows Server** guest OS in Azure; on-premises Windows Server only for dev/test. | V — [requirements](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/requirements-considerations-application-hosted-media-bots) |
| Networking | Each VM instance needs an **instance-level public IP** and a public-facing port per instance. | V — same page |
| Hosting | Cloud Service, Service Fabric with VM Scale Sets, or IaaS VMs. | V — same page |
| Media | 20 ms PCM 16 kHz frames (50 per second) and active/dominant speaker ids. | U — vendor docs and samples, not the Learn page |
| Permissions | Graph application permissions such as `Calls.AccessMedia.All` and `Calls.JoinGroupCall.All` with **tenant admin consent**. | U — exact list to confirm |
| Microsoft's guidance | The real-time media concepts page says real-time media bots are **not recommended for AI agent scenarios**. | V on a mirror of the Learn page, 2026-12-02; recheck on [Learn](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/real-time-media-concepts) |
| Team impact | A .NET service is a new runtime and a new owner role, outside ARCHITECTURE §5. | — |

## 2. Alternatives

- **Teams web via the extension (#2):** works for meetings opened in the browser. Desktop Teams stays on "share system
  audio" (ARCHITECTURE §4.3).
- **Graph `callTranscript` after the meeting:** available when Teams transcription was on. Application permission
  `OnlineMeetingTranscript.Read.All` (tenant-wide, admin consent plus an application access policy) or
  `OnlineMeetingTranscript.Read.Chat` (resource-specific consent, scheduled private chat meetings only). Status: V —
  [calltranscript-get](https://learn.microsoft.com/en-us/graph/api/calltranscript-get).
- **Teams meeting side panel app:** a UI surface only; no audio access found. Status: U.

## 3. Proof of concept: not run

The study does not recommend the media bot now, and Azure spend was not approved.

## 4. Go / no-go

- Application-hosted media bot: **no-go** (deferred; exit criteria in DECISIONS §6.2).
- Teams web via extension: **go** (#2).
- Graph callTranscript import: **later**, when a customer needs it; needs `MS_TENANT_ID`, `MS_CLIENT_ID`,
  `MS_CLIENT_SECRET` (listed in `docs/env.example` without values).
