// What a plugin's page module imports as `@volant/page`, `preact`, `preact/hooks` and `preact/jsx-runtime`: the page's own Preact and the
// page's parts plugins use. The page puts this on `globalThis.volant` before it starts, and a plugin's build (tools/plugin-page.mjs) reads each
// name from it, so a plugin renders with the page's Preact instance. It grows as plugins need more and promises nothing: a plugin rebuilds
// against the Volant Code it runs in.
export { Component, Fragment, cloneElement, createContext, createPortal, createRef, h, render, toChildArray } from 'preact';
export { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
export { jsx, jsxs } from 'preact/jsx-runtime';
export { MachineIcon } from '../connection/machineIcon.js';
export { environmentName } from '../connection/environment.js';
export { Menu, MenuButton, MenuRow, placeStripCard } from '../shell/menu.js';
export { useSlice } from '../shell/store.js';
export { copyText } from '../shell/clipboard.js';
