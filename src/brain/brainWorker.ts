/**
 * Fly Chess — Dedicated Web Worker for Fly Brain LIF simulation.
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import { createBrainWorkerHandler, type BrainWorkerRequest } from './workerProtocol';

const handleMessage = createBrainWorkerHandler();

self.onmessage = (event: MessageEvent<BrainWorkerRequest>) => {
  const response = handleMessage(event.data);
  self.postMessage(response);
};
