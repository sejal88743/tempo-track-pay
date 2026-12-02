# Project architecture rules

- Hydrate TanStack Start through `StartClient` on `document` so SSR bootstrap data and the rendered document stay aligned.
- Call client-side auth helpers directly and refresh cloud data in the background so slow sync cannot block sign-in.
