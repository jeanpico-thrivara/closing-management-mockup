# Acquisition-to-Close Clickable Mockup (React)

This is a clickable prototype (not production code) meant to approximate a D365 model-driven UI.

## Run locally

1) Unzip
2) In the project folder:

```bash
npm install
npm run dev
```

Then open the local URL Vite prints (usually http://localhost:5173).

## Notes
- Checklist rows are seeded from Template of DD Checklist v6.5.xlsx (src/seed/checklist.json).
- Review outcomes (Approve/Questions/Reject) are supported by the DD Review Cycle + Parallel Review Tracks artifacts.
- Workflow State, blocker logic, and external-party upload are labeled ASSUMPTION / OPEN QUESTION in the UI.