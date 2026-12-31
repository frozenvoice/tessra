import * as bodyState from './client/bodyState';
import * as messages from './client/messages';
import * as requestLifecycle from './client/requestLifecycle';
import * as requestTabLayout from './client/requestTabLayout';
import * as responseFormatting from './client/responseFormatting';
import * as serialization from './client/serialization';
import * as tabState from './client/tabState';
import * as utils from './client/utils';
import { mergeVariables } from '../services/variableMerge';

export const TessraClientRuntime = Object.freeze({
  ...serialization,
  ...bodyState,
  ...tabState,
  ...requestLifecycle,
  ...requestTabLayout,
  ...messages,
  ...responseFormatting,
  ...utils,
  mergeVariables,
});

Object.assign(globalThis, {
  TessraClientRuntime,
});
