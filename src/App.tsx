import React, { useState, useEffect, useMemo, useRef } from 'react';
import AuthGate from './components/AuthGate';
import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  signInWithCustomToken,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  writeBatch,
  query,
  where,
  getDocs,
  getDoc,
  arrayUnion,
  type Query,
} from 'firebase/firestore';
import {
  getTodayLocalYYYYMMDD,
  recentRunsCutoff,
  withOpenRun,
  rowsForStores,
  entriesForStores,
  getOperationalDateInTimezone,
  formatOperationalDateDisplay,
  isItemResponseUnfavorable,
  evaluateChecklistRun,
  runChecklistLabel,
  runShortLabel,
  issueSyncPatch,
  freshIssueSyncPatch,
  nextRunId,
} from './lib/storeOpsLogic';
import {
  STARTER_OPERATIONAL_TEMPLATES,
  resolveStoreTemplates,
  starterTemplatesFor,
  templateKind,
  templateStartLabel,
  defaultShiftLabel,
  countTemplateItems,
  countBlockingItems,
  buildNextVersion,
  checkStartTarget,
  duplicateTemplate,
  newCustomTemplate,
  makeTemplateId,
  type StoreTemplate,
} from './lib/templates';
import { TemplateEditor } from './components/TemplateEditor';
import LoopMark from './components/LoopMark';
import {
  storeDoc,
  mirrorId,
  mirrorDoc,
  memberDoc,
  derivePersonName,
  createStoreWithOwner,
  createInvite,
  joinStoreWithInvite,
  removeStoreMember,
  changeMemberRole,
  syncOwnMemberDisplayNames,
  saveTemplateVersion,
  createTemplate,
  deleteCustomTemplate,
  removeSharedListMember,
  recentRunsQueries,
  queueRunResponse,
  startRun,
  listenToRun,
  listenToMemberships,
  acknowledgeIssue,
  addIssueUpdate,
  resolveIssue,
  reopenIssue,
} from './lib/cloud';
import { signOutUser } from './lib/auth';
import {
  Sun,
  Layers,
  Sparkles,
  Plus,
  Check,
  Trash2,
  Calendar,
  Clock,
  MoreHorizontal,
  ChevronRight,
  ChevronDown,
  X,
  Undo2,
  AlertCircle,
  Home,
  ShoppingBag,
  Compass,
  Rocket,
  Heart,
  BookOpen,
  Briefcase,
  CheckCircle2,
  Database,
  FileText,
  ArrowLeft,
  Store,
  ShieldAlert,
  ClipboardCheck,
  AlertTriangle,
  Lock,
  Unlock,
  UserCheck,
  Building2,
  SlidersHorizontal,
  Info,
  ArrowRightLeft,
  MessageSquarePlus,
  CheckCheck,
  UserPlus,
  Flag,
  Bell,
  Users,
  Copy,
} from 'lucide-react';

// ============================================================================
// FIREBASE INITIALIZATION & ENVIRONMENT CONFIG
// ============================================================================
declare const __app_id: string | undefined;
declare const __firebase_config: string | undefined;
declare const __initial_auth_token: string | undefined;

// Explicit any (not implicit): these two module singletons are initialized in
// the try/catch below and consumed across ~50 call sites. Typing them as any
// preserves the exact semantics of the pre-remediation implicit-any baseline
// without propagating Firestore | null checks through every call site. This
// is documented debt in docs/TYPECHECK-BASELINE.txt, not a fix.
let db: any = null;
let auth: any = null;
let isFirebaseConfigured = false;
let firebaseConfigError: string | null = null;

// Resolve config: Vite env vars first (standalone hosting), then Canvas-injected globals.
const env = (import.meta as any).env || {};
const canvasConfig = typeof __firebase_config !== 'undefined' ? __firebase_config : undefined;
const firebaseConfigRaw = env.VITE_FIREBASE_CONFIG || canvasConfig;
const appId =
  (typeof __app_id !== 'undefined' && __app_id) || env.VITE_FIREBASE_APP_ID || 'loop-mvp-default';
const initialAuthToken =
  (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) ||
  env.VITE_FIREBASE_AUTH_TOKEN ||
  null;

try {
  if (firebaseConfigRaw) {
    const firebaseConfig = JSON.parse(firebaseConfigRaw);
    if (firebaseConfig && firebaseConfig.apiKey) {
      const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
      auth = getAuth(app);
      db = getFirestore(app);
      isFirebaseConfigured = true;
      // Local-only emulator wiring: dev builds opted in via VITE_USE_EMULATORS.
      // Dynamic imports so deployed builds never carry emulator hostnames.
      if (import.meta.env.DEV && env.VITE_USE_EMULATORS === 'true') {
        import('firebase/auth').then(({ connectAuthEmulator }) =>
          connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
        );
        import('firebase/firestore').then(({ connectFirestoreEmulator }) =>
          connectFirestoreEmulator(db, '127.0.0.1', 8080)
        );
      }
    }
  }
} catch (err) {
  // Malformed config must be distinguishable from absent config so the demo
  // banner reports the real cause instead of implying credentials are missing.
  firebaseConfigError = 'Firebase configuration is present but invalid (VITE_FIREBASE_CONFIG must be valid JSON with an apiKey field).';
  console.warn('Firebase config invalid, falling back to local memory mode.', err);
}

// ============================================================================
// DESIGN TOKENS & CONSTANTS
// ============================================================================
const LIST_COLORS = [
  { id: 'terracotta', name: 'Terracotta', hex: 'var(--color-brand)', bg: 'bg-brand/10', text: 'text-brand', ring: 'ring-brand' },
  { id: 'sage', name: 'Sage', hex: 'var(--color-sage)', bg: 'bg-sage/10', text: 'text-sage', ring: 'ring-sage' },
  { id: 'ochre', name: 'Ochre', hex: 'var(--color-ochre)', bg: 'bg-ochre/10', text: 'text-ochre', ring: 'ring-ochre' },
  { id: 'cobalt', name: 'Cobalt', hex: 'var(--color-cobalt)', bg: 'bg-cobalt/10', text: 'text-cobalt', ring: 'ring-cobalt' },
  { id: 'plum', name: 'Plum', hex: 'var(--color-plum)', bg: 'bg-plum/10', text: 'text-plum', ring: 'ring-plum' },
  { id: 'slate', name: 'Slate', hex: 'var(--color-slate)', bg: 'bg-slate/10', text: 'text-slate', ring: 'ring-slate' },
];

const LIST_ICONS = {
  layers: Layers,
  home: Home,
  shopping: ShoppingBag,
  compass: Compass,
  rocket: Rocket,
  heart: Heart,
  book: BookOpen,
  briefcase: Briefcase,
};
// Format a person's label without ever rendering a raw UID
const formatMemberLabel = (
  uid: string | null | undefined,
  memberLookup: Record<string, { display_name?: string; email?: string; role?: string }> = {},
  currentUserUid = '',
  currentUserLabel = ''
): string => {
  if (!uid) return '';
  if (uid === currentUserUid) return currentUserLabel || 'You';
  if (uid.startsWith('local-')) return 'You (Local)';
  const known = memberLookup[uid];
  if (known?.display_name && known.display_name.trim()) return known.display_name.trim();
  if (known?.email && known.email.includes('@')) return known.email.split('@')[0];
  if (uid.includes('@')) return uid.split('@')[0];
  return 'Teammate';
};

// Phase 3: Personal life & project starter templates ("Use template" creates a real list)
const STARTER_PERSONAL_TEMPLATES = [
  {
    id: 'tpl-daily-personal',
    title: 'Daily personal checklist',
    category: 'Personal',
    color: 'ochre',
    icon: 'sun' in LIST_ICONS ? 'sun' : 'home',
    description: 'A calm daily rhythm: body, space, and mind.',
    tasks: [
      'Make the bed',
      'Drink a full glass of water',
      '10 minutes of movement',
      'Inbox zero sweep',
      'Tidy one surface',
      'Plan tomorrow before bed',
    ],
  },
  {
    id: 'tpl-grocery',
    title: 'Grocery shopping',
    category: 'Personal',
    color: 'sage',
    icon: 'shopping',
    description: 'Full pantry sweep before heading to the store.',
    tasks: [
      'Check pantry staples',
      'Check fridge & freezer',
      'Plan 3 dinners for the week',
      'Produce: greens, fruit, aromatics',
      'Proteins for the week',
      'Grains, pasta, rice',
      'Dairy & alternatives',
      'Coffee / tea / snacks',
      'Household: paper goods, soap',
      'Check budget before checkout',
      'Bring reusable bags',
      'Put cold items away first',
    ],
  },
  {
    id: 'tpl-home-reset',
    title: 'Weekly home reset',
    category: 'Personal',
    color: 'cobalt',
    icon: 'home',
    description: 'One pass to bring the whole place back to baseline.',
    tasks: [
      'Change bed linens',
      'Laundry: wash, dry, fold',
      'Vacuum main rooms',
      'Clean bathroom',
      'Wipe kitchen surfaces & sink',
      'Take out trash & recycling',
      'Restock paper goods & soap',
      'Clear the entryway',
    ],
  },
  {
    id: 'tpl-weekend-trip',
    title: 'Weekend trip',
    category: 'Personal',
    color: 'plum',
    icon: 'compass',
    description: 'Pack light, leave nothing behind.',
    tasks: [
      'Confirm reservations & tickets',
      'Check the weather',
      'Charge phone, camera, power bank',
      'Pack clothes for 2 days',
      'Toiletries kit',
      'Medications & vitamins',
      'Wallet: ID, cards, cash',
      'Snacks & water bottle',
      'Download offline maps',
      'Set an out-of-office reply',
    ],
  },
  {
    id: 'tpl-moving-prep',
    title: 'Moving preparation',
    category: 'Personal',
    color: 'terracotta',
    icon: 'home',
    description: 'Six weeks of moving tasks in one list.',
    tasks: [
      'Set move-out / move-in dates',
      'Book movers or rental truck',
      'Start decluttering: donate pile',
      'Order boxes & packing tape',
      'Pack non-essentials first',
      'Label boxes by room & priority',
      'Schedule utility shutoff & setup',
      'File change of address',
      'Transfer internet service',
      'Arrange time off from work',
      'Confirm elevator / COI if needed',
      'Pack an essentials night bag',
      'Photograph meters & empty rooms',
      'Deep clean or book cleaners',
    ],
  },
  {
    id: 'tpl-side-project',
    title: 'Side-project launch',
    category: 'Projects',
    color: 'slate',
    icon: 'rocket',
    description: 'From rough idea to shipped, in order.',
    tasks: [
      'Write the one-sentence pitch',
      'Define the core loop (smallest version)',
      'Cut every feature not in the core loop',
      'Sketch the key screens',
      'Set up the repo & skeleton',
      'Build the happy path end to end',
      'Dogfood it yourself for a week',
      'Fix the three most annoying things',
      'Write the landing page copy',
      'Make one shareable demo asset',
      'Post it somewhere public',
    ],
  },
];

// STORE OPERATIONS: STARTER TEMPLATES & OUTCOME ENGINE
// ============================================================================
// Starter templates live in src/lib/templates.ts (shared with store seeding).

// Get YYYY-MM-DD in a specific IANA timezone (e.g., 'America/New_York')
// ============================================================================
// DATE HELPERS (Timezone-safe Date-Only vs Timed Deadlines)
// ============================================================================


function getRelativeDateYYYYMMDD(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatTaskDueLabel(task) {
  const todayStr = getTodayLocalYYYYMMDD();
  const tomorrowStr = getRelativeDateYYYYMMDD(1);

  if (task.due_date) {
    if (task.due_date === todayStr) return { label: 'Today', isOverdue: false, isToday: true };
    if (task.due_date === tomorrowStr) return { label: 'Tomorrow', isOverdue: false, isToday: false };
    const isOverdue = task.due_date < todayStr && task.status !== 'completed';
    const [y, m, d] = task.due_date.split('-').map(Number);
    const localDate = new Date(y, m - 1, d);
    const formatted = localDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return { label: formatted, isOverdue, isToday: false };
  }

  if (task.due_at) {
    const dt = new Date(task.due_at);
    const dtDateStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    const isOverdue = dt.getTime() < Date.now() && task.status !== 'completed';
    const isToday = dtDateStr === todayStr;
    const timeStr = dt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (isToday) return { label: `Today, ${timeStr}`, isOverdue, isToday: true };
    const dateStr = dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return { label: `${dateStr}, ${timeStr}`, isOverdue, isToday: false };
  }

  return null;
}

// ============================================================================
// ISOLATED DEMO SEED DATA GENERATOR
// ============================================================================
function buildDemoSeedData(ownerId) {
  const now = new Date().toISOString();
  const today = getTodayLocalYYYYMMDD();
  const tomorrow = getRelativeDateYYYYMMDD(1);
  const yesterday = getRelativeDateYYYYMMDD(-1);

  const lists = [
    {
      id: 'demo-list-weekend',
      owner_id: ownerId,
      title: 'Weekend Getaway',
      description: 'Cabin trip upstate — packing, snacks, and route prep.',
      color: 'sage',
      icon: 'compass',
      created_at: now,
      updated_at: now,
    },
    {
      id: 'demo-list-apartment',
      owner_id: ownerId,
      title: 'Apartment Reset',
      description: 'Sunday tidy-up so Monday morning feels effortless.',
      color: 'terracotta',
      icon: 'home',
      created_at: now,
      updated_at: now,
    },
    {
      id: 'demo-list-sideproject',
      owner_id: ownerId,
      title: 'Side Project Launch',
      description: 'Final polish before sharing the beta link with early testers.',
      color: 'cobalt',
      icon: 'rocket',
      created_at: now,
      updated_at: now,
    },
  ];

  const tasks = [
    // Weekend Getaway
    {
      id: 'demo-task-1',
      list_id: 'demo-list-weekend',
      title: 'Confirm cabin check-in code with host',
      notes: 'Lockbox code usually arrives 24 hours ahead via message.',
      status: 'completed',
      assignee_id: null,
      due_date: yesterday,
      due_at: null,
      position: 1000,
      completed_at: now,
      created_at: now,
      updated_at: now,
    },
    {
      id: 'demo-task-2',
      list_id: 'demo-list-weekend',
      title: 'Download offline maps for the mountain pass',
      notes: 'Cell reception drops right after exit 19.',
      status: 'active',
      assignee_id: null,
      due_date: today,
      due_at: null,
      position: 2000,
      completed_at: null,
      created_at: now,
      updated_at: now,
    },
    {
      id: 'demo-task-3',
      list_id: 'demo-list-weekend',
      title: 'Pack pour-over coffee kit and beans',
      notes: '',
      status: 'active',
      assignee_id: null,
      due_date: tomorrow,
      due_at: null,
      position: 3000,
      completed_at: null,
      created_at: now,
      updated_at: now,
    },
    // Apartment Reset
    {
      id: 'demo-task-4',
      list_id: 'demo-list-apartment',
      title: 'Clear kitchen counters and run dishwasher',
      notes: '',
      status: 'active',
      assignee_id: null,
      due_date: today,
      due_at: null,
      position: 1000,
      completed_at: null,
      created_at: now,
      updated_at: now,
    },
    {
      id: 'demo-task-5',
      list_id: 'demo-list-apartment',
      title: 'Water indoor plants and herbs',
      notes: '',
      status: 'active',
      assignee_id: null,
      due_date: today,
      due_at: null,
      position: 2000,
      completed_at: null,
      created_at: now,
      updated_at: now,
    },
    // Side Project Launch
    {
      id: 'demo-task-6',
      list_id: 'demo-list-sideproject',
      title: 'Double-check mobile layout on narrow viewports',
      notes: 'Verify touch targets and bottom sheet drawer.',
      status: 'active',
      assignee_id: null,
      due_date: tomorrow,
      due_at: null,
      position: 1000,
      completed_at: null,
      created_at: now,
      updated_at: now,
    },
  ];

  return { lists, tasks };
}

// Isolated Demo Store Workspace Seed (Demonstrates the 10-step Closing -> Handoff -> Opening -> Resolution story)
function buildStoreOpsDemoSeed(ownerId) {
  const now = new Date().toISOString();
  const storeTimezone = 'America/New_York';
  const opDate = getOperationalDateInTimezone(storeTimezone);
  const yesterdayDate = getRelativeDateYYYYMMDD(-1);
  const openingTpl = STARTER_OPERATIONAL_TEMPLATES[0];
  const closingTpl = STARTER_OPERATIONAL_TEMPLATES[1];

  const stores = [
    {
      id: 'demo-store-downtown',
      owner_id: ownerId,
      name: 'Downtown Flagship',
      code: 'STR-01',
      timezone: storeTimezone,
      shift_label: 'Full Day',
      created_at: now,
    },
    {
      id: 'demo-store-westside',
      owner_id: ownerId,
      name: 'Westside Market',
      code: 'STR-02',
      timezone: 'America/Chicago',
      shift_label: 'Full Day',
      created_at: now,
    },
  ];

  // Previous submitted closing run + in-progress opening run
  const runs = [
    {
      id: 'demo-run-closing-prev',
      store_id: 'demo-store-downtown',
      store_name: 'Downtown Flagship',
      store_timezone: storeTimezone,
      operational_date: yesterdayDate,
      shift_label: 'Evening Closing',
      type: 'closing',
      template_id: closingTpl.id,
      template_version: closingTpl.version,
      template_snapshot: JSON.parse(JSON.stringify(closingTpl)),
      status: 'submitted',
      started_by: ownerId,
      started_by_name: 'Jordan Lee (Demo Closer)',
      started_at: now,
      submitted_at: now,
      submitted_by_name: 'Jordan Lee (Demo Closer)',
      outcome: {
        code: 'submitted_with_issues',
        label: 'Submitted with issues',
        tone: 'warning',
        reason: 'Closing checklist submitted with 2 unresolved issues for handoff.',
        submitted_issues_snapshot: [
          {
            issue_id: 'demo-issue-printer',
            title: 'Receipt printer disconnects',
            status_at_submission: 'open',
            blocking_at_submission: false,
            workaround_at_submission: 'Use register 2 for printed receipts',
            owner_at_submission: 'Alex Rivera (Demo)',
          },
          {
            issue_id: 'demo-issue-bags',
            title: 'Low stock of medium shopping bags (1 bundle left)',
            status_at_submission: 'open',
            blocking_at_submission: false,
            workaround_at_submission: 'Use large kraft bags at Register 1 if needed',
            owner_at_submission: 'Samira Patel (Demo)',
          },
        ],
      },
      reopen_history: [],
      responses: {
        'close-tidy': {
          answered: true,
          value: true,
          issue_note: '',
          waived: false,
          updated_by_name: 'Jordan Lee (Demo)',
          updated_at: now,
        },
        'close-displays': {
          answered: true,
          value: 'yes',
          issue_note: '',
          waived: false,
          updated_by_name: 'Jordan Lee (Demo)',
          updated_at: now,
        },
        'close-printer': {
          answered: true,
          value: 'no',
          issue_title: 'Receipt printer disconnects',
          issue_note: 'Register 1 loses USB connection intermittently during batch print.',
          workaround: 'Use register 2 for printed receipts',
          owner_name: 'Alex Rivera (Demo)',
          blocks_opening: false,
          flagged_for_next_opening: true,
          linked_issue_id: 'demo-issue-printer',
          waived: false,
          updated_by_name: 'Jordan Lee (Demo)',
          updated_at: now,
        },
        'close-devices': {
          answered: true,
          value: 'yes',
          issue_note: '',
          waived: false,
          updated_by_name: 'Jordan Lee (Demo)',
          updated_at: now,
        },
        'close-shutdown': {
          answered: true,
          value: true,
          issue_note: '',
          waived: false,
          updated_by_name: 'Jordan Lee (Demo)',
          updated_at: now,
        },
        'close-pos-batch': {
          answered: true,
          value: 'yes',
          issue_note: '',
          waived: false,
          updated_by_name: 'Jordan Lee (Demo)',
          updated_at: now,
        },
        'close-bags-count': {
          answered: true,
          value: 1,
          issue_title: 'Low stock of medium shopping bags (1 bundle left)',
          issue_note: 'Only 1 bundle of medium shopping bags left in front stock.',
          workaround: 'Use large kraft bags at Register 1 if needed',
          owner_name: 'Samira Patel (Demo)',
          blocks_opening: false,
          flagged_for_next_opening: true,
          linked_issue_id: 'demo-issue-bags',
          waived: false,
          updated_by_name: 'Jordan Lee (Demo)',
          updated_at: now,
        },
        'close-cleaning': {
          answered: true,
          value: true,
          issue_note: '',
          waived: false,
          updated_by_name: 'Jordan Lee (Demo)',
          updated_at: now,
        },
        'close-handoff-note': {
          answered: true,
          value: 'Register 1 receipt printer needs cable swap; use Register 2 until Alex checks it.',
          issue_note: '',
          waived: false,
          updated_by_name: 'Jordan Lee (Demo)',
          updated_at: now,
        },
      },
    },
    {
      id: 'demo-run-opening-today',
      store_id: 'demo-store-downtown',
      store_name: 'Downtown Flagship',
      store_timezone: storeTimezone,
      operational_date: opDate,
      shift_label: 'Morning Opening',
      type: 'opening',
      template_id: openingTpl.id,
      template_version: openingTpl.version,
      template_snapshot: JSON.parse(JSON.stringify(openingTpl)),
      status: 'in_progress', // 'in_progress' | 'submitted'
      started_by: ownerId,
      started_by_name: 'Alex Rivera (Demo Opener)',
      started_at: now,
      submitted_at: null,
      submitted_by_name: null,
      outcome: null,
      reopen_history: [],
      responses: {
        'open-access': {
          answered: true,
          value: 'yes',
          issue_note: '',
          waived: false,
          updated_by_name: 'Alex Rivera (Demo)',
          updated_at: now,
        },
        'open-damage': {
          answered: true,
          value: 'yes',
          issue_note: '',
          waived: false,
          updated_by_name: 'Alex Rivera (Demo)',
          updated_at: now,
        },
        'open-prev-notes': {
          answered: true,
          value: true,
          issue_note: '',
          waived: false,
          updated_by_name: 'Alex Rivera (Demo)',
          updated_at: now,
        },
        'open-team-present': {
          answered: true,
          value: 'yes',
          issue_note: '',
          waived: false,
          updated_by_name: 'Alex Rivera (Demo)',
          updated_at: now,
        },
        'open-pos': {
          answered: true,
          value: 'yes',
          issue_note: '',
          waived: false,
          updated_by_name: 'Alex Rivera (Demo)',
          updated_at: now,
        },
        'open-handhelds': {
          answered: true,
          value: 'na',
          issue_note: '',
          waived: false,
          updated_by_name: 'Samira Patel (Demo)',
          updated_at: now,
        },
      },
    },
  ];

  // Store-level persistent issues carried across shifts without daily duplication
  const issues = [
    {
      id: 'demo-issue-printer',
      store_id: 'demo-store-downtown',
      source_run_id: 'demo-run-closing-prev',
      source_run_label: `Store Closing · ${yesterdayDate}`,
      source_item_id: 'close-printer',
      linked_run_ids: ['demo-run-closing-prev'],
      title: 'Receipt printer disconnects',
      description: 'Register 1 loses USB connection intermittently during batch print.',
      workaround: 'Use register 2 for printed receipts',
      blocking: false,
      flagged_for_next_opening: true,
      status: 'open', // 'open' | 'in_progress' | 'resolved'
      owner_name: 'Alex Rivera (Demo)',
      assignee_name: 'Alex Rivera (Demo)',
      acknowledged_by: null,
      acknowledged_at: null,
      resolved_by: null,
      resolved_at: null,
      resolution_note: '',
      created_by: ownerId,
      created_by_name: 'Jordan Lee (Demo Closer)',
      created_at: now,
      reopen_history: [],
      updates: [
        {
          id: 'upd-printer-1',
          author_name: 'Jordan Lee (Demo Closer)',
          text: 'Reported during closing wrap-up. Workaround: Use Register 2 until cable is replaced.',
          created_at: now,
        },
      ],
    },
    {
      id: 'demo-issue-bags',
      store_id: 'demo-store-downtown',
      source_run_id: 'demo-run-closing-prev',
      source_run_label: `Store Closing · ${yesterdayDate}`,
      source_item_id: 'close-bags-count',
      linked_run_ids: ['demo-run-closing-prev'],
      title: 'Low stock of medium shopping bags (1 bundle left)',
      description: 'Need restock from backroom or morning delivery pallet.',
      workaround: 'Use large kraft bags at Register 1 if needed',
      blocking: false,
      flagged_for_next_opening: true,
      status: 'in_progress',
      owner_name: 'Samira Patel (Demo)',
      assignee_name: 'Samira Patel (Demo)',
      acknowledged_by: 'Alex Rivera (Demo Opener)',
      acknowledged_at: now,
      resolved_by: null,
      resolved_at: null,
      resolution_note: '',
      created_by: 'demo-closer-uid',
      created_by_name: 'Jordan Lee (Demo Closer)',
      created_at: now,
      reopen_history: [],
      updates: [
        {
          id: 'upd-1',
          author_name: 'Alex Rivera (Demo Opener)',
          text: 'Confirmed 4 boxes on morning delivery manifest; will restock at 8:45 AM.',
          created_at: now,
        },
      ],
    },
  ];

  return { stores, runs, issues };
}

// ============================================================================
// MAIN APPLICATION COMPONENT
// ============================================================================
export default function App() {
  // Auth & Persistence Mode
  const [user, setUser] = useState<any>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [isLocalMode, setIsLocalMode] = useState<boolean>(!isFirebaseConfigured);
  const [authFatal, setAuthFatal] = useState<string | null>(null);
  // Demo mode: an in-memory sample store anyone can explore without an account.
  // Nothing is read from or written to Firebase while it is active.
  const [demoMode, setDemoMode] = useState<boolean>(false);
  const demoModeRef = useRef<boolean>(false);

  // Core Data State
  const [lists, setLists] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [loadingData, setLoadingData] = useState<boolean>(true);
  const [syncError, setSyncError] = useState<string | null>(null);
  // Store Operations State (Phase 1 & 2: Stores, Templates, Runs, Store-Level Issues)
  const [stores, setStores] = useState<any[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>('');
  // Saved store templates keyed by store id (cloud: Firestore listener; local/demo: in-memory).
  // Effective templates per store = resolveStoreTemplates(storeId, saved).
  const [savedTemplatesByStore, setSavedTemplatesByStore] = useState<Record<string, StoreTemplate[]>>({});
  const [templateEditorState, setTemplateEditorState] = useState<{
    template: StoreTemplate;
    mode: 'edit' | 'create';
  } | null>(null);
  const [syncedRuns, setRuns] = useState<any[]>([]);
  const [openRun, setOpenRun] = useState<any>(null); // the run on screen, followed on its own (L42)
  const [issues, setIssues] = useState<any[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const runs = useMemo(
    () => withOpenRun(syncedRuns, openRun, activeRunId),
    [syncedRuns, openRun, activeRunId]
  );
  // A resumed run can be older than the synced window; remember its store so it still loads (L8).
  const [startedRun, setStartedRun] = useState<{ id: string; storeId: string } | null>(null);
  const activeRunStoreId: string | null =
    runs.find((r) => r.id === activeRunId)?.store_id ||
    (startedRun?.id === activeRunId ? startedRun?.storeId : null) ||
    null;
  // Template id to start a run from ('opening' | 'closing' | 'custom-…'); null = closed.
  const [startRunModalType, setStartRunModalType] = useState<string | null>(null);
  const [activeOpsRole, setActiveOpsRole] = useState<'manager' | 'team_member'>('manager'); // 'manager' | 'team_member' (for demo/testing waivers & reopens)
  const pendingStoreSelectionRef = useRef<string | null>(null);
  const [storeMemberships, setStoreMemberships] = useState<any[]>([]); // [{store_id, role, uid, display_name}] from storeMembers mirror
  const membershipsRef = useRef<{ refresh: () => void; unsubscribe: () => void } | null>(null);
  const storeNamesRef = useRef<Record<string, string>>({}); // for the lost-access message
  const [storeDirectory, setStoreDirectory] = useState<Record<string, any[]>>({});
  const [invitePanelCode, setInvitePanelCode] = useState<string | null>(null);
  const [joinCode, setJoinCode] = useState<string>('');
  const [opsLoadError, setOpsLoadError] = useState<string | null>(null);

  // Navigation & UI State
  const [activeDestination, setActiveDestination] = useState<string>('today'); // 'today' | 'lists' | 'list-detail' | 'store-ops' | 'run-detail' | 'templates'
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [shareModalListId, setShareModalListId] = useState<string | null>(null);
  const [isCreateListOpen, setIsCreateListOpen] = useState<boolean>(false);
  const [showCompletedTasks, setShowCompletedTasks] = useState<boolean>(false);

  // Celebration tracking (prevent repeated celebration after refresh)
  const celebratedListIdsRef = useRef<Set<string>>(new Set());
  const [celebratingListId, setCelebratingListId] = useState<string | null>(null);

  // Toast & Undo State
  const [toast, setToast] = useState<any>(null);
  const toastTimeoutRef = useRef<any>(null);

  const showToast = (message: string, options: any = {}) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToast({
      id: Date.now(),
      message,
      type: options.type || 'info', // 'info' | 'error'
      onUndo: options.onUndo || null,
      onRetry: options.onRetry || null,
    });
    toastTimeoutRef.current = setTimeout(() => {
      setToast(null);
    }, options.duration || 5000);
  };

  // ==========================================================================
  // 1. AUTHENTICATION LIFECYCLE
  // ==========================================================================
  useEffect(() => {
    if (!isFirebaseConfigured || !auth) {
      setUser({ uid: 'local-demo-user', displayName: 'You (Local)' });
      setIsLocalMode(true);
      setAuthReady(true);
      setLoadingData(false);
      return;
    }

    let isMounted = true;
    if (initialAuthToken) {
      signInWithCustomToken(auth, initialAuthToken).catch((err) => {
        console.error('Token sign-in failed:', err);
        if (isMounted) {
          setAuthFatal('Your session could not be authenticated. Sign in to continue.');
          setAuthReady(true);
          setLoadingData(false);
        }
      });
    }

    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      if (!isMounted) return;
      if (demoModeRef.current) {
        setAuthReady(true);
        return;
      }
      if (firebaseUser) {
        setUser(firebaseUser);
        setIsLocalMode(false);
        setAuthFatal(null);
      } else {
        setUser(null);
      }
      setAuthReady(true);
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

  // ==========================================================================
  // 2. FIRESTORE REALTIME SUBSCRIPTIONS (Strict User-Scoped Paths)
  // ==========================================================================
  useEffect(() => {
    if (!authReady || !user || isLocalMode || !db) return;

    setLoadingData(true);
    setSyncError(null);

    const listsCol = collection(db, 'artifacts', appId, 'users', user.uid, 'lists');
    const tasksCol = collection(db, 'artifacts', appId, 'users', user.uid, 'tasks');

    let listsLoaded = false;
    let tasksLoaded = false;

    const checkReady = () => {
      if (listsLoaded && tasksLoaded) setLoadingData(false);
    };

    const unsubLists = onSnapshot(
      listsCol,
      (snapshot) => {
        const fetched = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        fetched.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
        // Preserve shared lists (Phase 2) which live in a separate subscription
        setLists((prev) => [...fetched, ...prev.filter((l) => l.is_shared)]);
        listsLoaded = true;
        checkReady();
      },
      (err) => {
        console.error('Error syncing lists:', err);
        setSyncError('Unable to load your lists. Check your connection.');
        setLoadingData(false);
      }
    );

    const unsubTasks = onSnapshot(
      tasksCol,
      (snapshot) => {
        const fetched = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        fetched.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
        // Preserve shared tasks (Phase 2) which live in a separate subscription
        setTasks((prev) => [...fetched, ...prev.filter((t) => t.is_shared)]);
        tasksLoaded = true;
        checkReady();
      },
      (err) => {
        console.error('Error syncing tasks:', err);
        setSyncError('Unable to sync tasks. Check your connection.');
        setLoadingData(false);
      }
    );

    // Phase 2: Shared lists & tasks (cross-user collaboration)
    const sharedListsQuery = query(
      collection(db, 'artifacts', appId, 'sharedLists'),
      where('members', 'array-contains', user.uid)
    );
    const sharedTasksQuery = query(
      collection(db, 'artifacts', appId, 'sharedTasks'),
      where('members', 'array-contains', user.uid)
    );

    const unsubSharedLists = onSnapshot(
      sharedListsQuery,
      (snapshot) => {
        const fetched = snapshot.docs.map((d) => ({
          id: d.id,
          ...d.data(),
          is_shared: true,
        }));
        fetched.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
        setLists((prev) => [...prev.filter((l) => !l.is_shared), ...fetched]);
      },
      (err) => {
        console.error('Error syncing shared lists:', err);
      }
    );

    const unsubSharedTasks = onSnapshot(
      sharedTasksQuery,
      (snapshot) => {
        const fetched = snapshot.docs.map((d) => ({
          id: d.id,
          ...d.data(),
          is_shared: true,
        }));
        fetched.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
        setTasks((prev) => [...prev.filter((t) => !t.is_shared), ...fetched]);
      },
      (err) => {
        console.error('Error syncing shared tasks:', err);
      }
    );

    return () => {
      unsubLists();
      unsubTasks();
    };
  }, [authReady, user, isLocalMode]);

  // ==========================================================================
  // 2B. STORE-SCOPED SUBSCRIPTIONS (multi-user store operations)
  // Mirror docs (storeMembers/{storeId_uid}) drive per-store listeners so every
  // member of a store reads the same runs/issues. Personal data stays strictly
  // user-scoped and never crosses this boundary.
  // ==========================================================================
  useEffect(() => {
    if (!authReady || !user || isLocalMode || !db) return;
    const memberships = listenToMemberships({
      db,
      appId,
      uid: user.uid,
      onMemberships: (next: any[], lostStoreIds: string[]) => {
        setStoreMemberships((prev) => {
          const same =
            prev.length === next.length &&
            prev.every((p, i) => JSON.stringify(p) === JSON.stringify(next[i]));
          return same ? prev : next;
        });
        setOpsLoadError(null);
        if (lostStoreIds.length > 0) {
          const names = lostStoreIds.map((id) => storeNamesRef.current[id] || 'this store');
          setTemplateEditorState((prev) =>
            prev && lostStoreIds.includes(prev.template.store_id || '') ? null : prev
          );
          showToast(`You no longer have access to ${names.join(', ')}`, { type: 'error', duration: 10000 });
        }
      },
      onError: (err: unknown) => {
        console.error('Error syncing store memberships:', err);
        setOpsLoadError('Unable to verify your store access. Retrying…');
      },
    });
    membershipsRef.current = memberships;
    return () => {
      membershipsRef.current = null;
      memberships.unsubscribe();
    };
  }, [authReady, user, isLocalMode]);

  useEffect(() => {
    if (!authReady || !user || isLocalMode || !db) return;
    // Drop everything held for stores the user is no longer a member of.
    const memberStoreIds = new Set<string>(storeMemberships.map((m) => m.store_id));
    setStores((prev) => rowsForStores(prev, memberStoreIds, (st) => st.id));
    setRuns((prev) => rowsForStores(prev, memberStoreIds, (r) => r.store_id));
    setIssues((prev) => rowsForStores(prev, memberStoreIds, (i) => i.store_id));
    setStoreDirectory((prev) => entriesForStores(prev, memberStoreIds));
    setSavedTemplatesByStore((prev) => entriesForStores(prev, memberStoreIds));
    if (storeMemberships.length === 0) return;
    const unsubs: Array<() => void> = [];
    storeMemberships.forEach(({ store_id }) => {
      if (!store_id) return;
      unsubs.push(
        onSnapshot(
          storeDoc(db, appId, store_id),
          (snap) => {
            if (!snap.exists()) return;
            const data: any = { id: snap.id, ...snap.data() };
            storeNamesRef.current[store_id] = data.name;
            setStores((prev) => {
              const next = [...prev.filter((st) => st.id !== store_id), data];
              next.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
              return next;
            });
          },
          (err) => {
            console.error(`Error syncing store ${store_id}:`, err);
            setOpsLoadError('Unable to sync store data. Check your connection.');
          }
        )
      );
      unsubs.push(
        onSnapshot(
          collection(db, 'artifacts', appId, 'stores', store_id, 'members'),
          (snapshot) => {
            const membersList = snapshot.docs.map((d) => ({ uid: d.id, ...d.data() }));
            setStoreDirectory((prev) => ({ ...prev, [store_id]: membersList }));
          },
          (err) => {
            console.error(`Error syncing members for store ${store_id}:`, err);
            // Likely removed from the store: ask the server again (see listenToMemberships).
            if (err.code === 'permission-denied') membershipsRef.current?.refresh();
          }
        )
      );
      unsubs.push(
        onSnapshot(
          collection(db, 'artifacts', appId, 'stores', store_id, 'templates'),
          (snapshot) => {
            const saved = snapshot.docs.map((d) => ({ ...(d.data() as StoreTemplate), id: d.id }));
            setSavedTemplatesByStore((prev) => ({ ...prev, [store_id]: saved }));
          },
          (err) => {
            console.error(`Error syncing templates for store ${store_id}:`, err);
          }
        )
      );
      let runDocMap: Record<string, any> = {};
      const subRespMap: Record<string, Record<string, any>> = {};
      const respUnsubs: Record<string, () => void> = {};

      const publishStoreRuns = () => {
        const mergedRuns = Object.values(runDocMap).map((r) => ({
          ...r,
          responses: {
            ...(r.responses || {}),
            ...(subRespMap[r.id] || {}),
          },
        }));
        setRuns((prev) => {
          const next = [...prev.filter((r) => r.store_id !== store_id), ...mergedRuns];
          next.sort((a, b) => (b.started_at || '').localeCompare(a.started_at || ''));
          return next;
        });
      };

      const runQueries: Query[] = recentRunsQueries({
        db,
        appId,
        storeId: store_id,
        cutoff: recentRunsCutoff(getTodayLocalYYYYMMDD()),
      });
      const runMapsByQuery: Array<Record<string, any>> = runQueries.map(() => ({}));
      runQueries.forEach((runQuery, queryIdx) => unsubs.push(
        onSnapshot(
          runQuery,
          (snapshot) => {
            const queryMap: Record<string, any> = {};
            snapshot.docs.forEach((d) => {
              queryMap[d.id] = { id: d.id, ...d.data() };
            });
            runMapsByQuery[queryIdx] = queryMap;
            const nextMap: Record<string, any> = Object.assign({}, ...runMapsByQuery);
            Object.keys(nextMap).forEach((rId) => {
              if (!respUnsubs[rId]) {
                respUnsubs[rId] = onSnapshot(
                  collection(db, 'artifacts', appId, 'stores', store_id, 'runs', rId, 'responses'),
                  (respSnap) => {
                    const itemMap: Record<string, any> = {};
                    respSnap.docs.forEach((rd) => {
                      itemMap[rd.id] = rd.data();
                    });
                    subRespMap[rId] = itemMap;
                    publishStoreRuns();
                  },
                  (err) => {
                    console.error(`Error syncing run responses for ${rId}:`, err);
                  }
                );
              }
            });
            Object.keys(respUnsubs).forEach((oldId) => {
              if (!nextMap[oldId]) {
                respUnsubs[oldId]();
                delete respUnsubs[oldId];
                delete subRespMap[oldId];
              }
            });
            runDocMap = nextMap;
            publishStoreRuns();
          },
          (err) => {
            console.error(`Error syncing runs for store ${store_id}:`, err);
          }
        )
      ));
      unsubs.push(() => {
        Object.values(respUnsubs).forEach((u) => u());
      });
      unsubs.push(
        onSnapshot(
          collection(db, 'artifacts', appId, 'stores', store_id, 'issues'),
          (snapshot) => {
            const fetched = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
            setIssues((prev) => {
              const next = [...prev.filter((i) => i.store_id !== store_id), ...fetched];
              next.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
              return next;
            });
          },
          (err) => {
            console.error(`Error syncing issues for store ${store_id}:`, err);
          }
        )
      );
    });
    return () => unsubs.forEach((u) => u());
  }, [authReady, user, isLocalMode, storeMemberships]);

  // Follow the run on screen by ID: submitting a run older than the cutoff
  // removes it from both recent-runs queries, but it must stay open.
  const canReadActiveRun = storeMemberships.some((m) => m.store_id === activeRunStoreId);
  useEffect(() => {
    if (!authReady || !user || isLocalMode || !db) return;
    if (!activeRunId || !activeRunStoreId || !canReadActiveRun) return;
    const unsubscribe = listenToRun({
      db,
      appId,
      storeId: activeRunStoreId,
      runId: activeRunId,
      onRun: (run: any) => {
        setOpenRun(run);
        if (!run) setStartedRun(null);
      },
      onError: (err: unknown) => console.error(`Error syncing open run ${activeRunId}:`, err),
    });
    return () => {
      unsubscribe();
      setOpenRun(null);
    };
  }, [authReady, user, isLocalMode, activeRunId, activeRunStoreId, canReadActiveRun]);

  // Keep own member + mirror display_name in sync when Auth profile updates
  useEffect(() => {
    if (!authReady || !user || isLocalMode || !db || storeMemberships.length === 0) return;
    const expectedName = derivePersonName({
      displayName: user.displayName,
      email: user.email,
    });
    const staleStoreIds = storeMemberships
      .filter((m) => m.store_id && m.display_name !== expectedName)
      .map((m) => m.store_id);
    if (staleStoreIds.length === 0) return;
    syncOwnMemberDisplayNames({
      db,
      appId,
      uid: user.uid,
      storeIds: staleStoreIds,
      displayName: user.displayName || '',
      email: user.email || '',
    }).catch((err) => {
      console.error('Failed to sync own member display_name:', err);
    });
  }, [authReady, user?.uid, user?.displayName, user?.email, isLocalMode, storeMemberships]);

  // Keep selectedStoreId synced with available stores. A store the user just
  // created or joined is selected immediately but only arrives in `stores` once
  // the server commits it; don't fall back to stores[0] while it is pending.
  useEffect(() => {
    const pending = pendingStoreSelectionRef.current;
    if (pending) {
      if (stores.some((s) => s.id === pending)) {
        pendingStoreSelectionRef.current = null;
        if (selectedStoreId !== pending) setSelectedStoreId(pending);
      }
      return;
    }
    if (stores.length > 0 && (!selectedStoreId || !stores.some((s) => s.id === selectedStoreId))) {
      setSelectedStoreId(stores[0].id);
    }
  }, [stores, selectedStoreId]);

  // Pre-populate celebratedListIdsRef on initial load so existing 100% lists don't re-celebrate
  useEffect(() => {
    if (!loadingData && lists.length > 0) {
      lists.forEach((list) => {
        const listTasks = tasks.filter((t) => t.list_id === list.id);
        if (listTasks.length > 0 && listTasks.every((t) => t.status === 'completed')) {
          celebratedListIdsRef.current.add(list.id);
        }
      });
    }
  }, [loadingData]);

  // ==========================================================================
  // 3A. PERSONAL LIST & TASK MUTATIONS
  // ==========================================================================
  const handleLoadDemoData = async () => {
    if (!user) return;
    const { lists: demoLists, tasks: demoTasks } = buildDemoSeedData(user.uid);
    try {
      if (isLocalMode) {
        setLists((prev) => {
          const ids = new Set(prev.map((l) => l.id));
          return [...prev, ...demoLists.filter((l) => !ids.has(l.id))];
        });
        setTasks((prev) => {
          const ids = new Set(prev.map((t) => t.id));
          return [...prev, ...demoTasks.filter((t) => !ids.has(t.id))];
        });
      } else {
        const batch = writeBatch(db);
        demoLists.forEach((l) => {
          const { id, ...data } = l;
          batch.set(doc(db, 'artifacts', appId, 'users', user.uid, 'lists', id), data);
        });
        demoTasks.forEach((t) => {
          const { id, ...data } = t;
          batch.set(doc(db, 'artifacts', appId, 'users', user.uid, 'tasks', id), data);
        });
        await batch.commit();
      }
      showToast('Loaded sample personal lists');
    } catch (err) {
      console.error('Failed to load sample lists:', err);
      showToast('Could not load sample lists.', { type: 'error' });
    }
  };

  const handleCreateList = async ({ title, description, color, icon }) => {
    if (!user || !title.trim()) return;
    const now = new Date().toISOString();
    const newList = {
      owner_id: user.uid,
      title: title.trim(),
      description: (description || '').trim(),
      color: color || 'terracotta',
      icon: icon || 'layers',
      created_at: now,
      updated_at: now,
    };

    try {
      if (isLocalMode) {
        const id = `local-list-${Date.now()}`;
        setLists((prev) => [...prev, { id, ...newList }]);
        setSelectedListId(id);
      } else {
        const listsCol = collection(db, 'artifacts', appId, 'users', user.uid, 'lists');
        const ref = await addDoc(listsCol, newList);
        setSelectedListId(ref.id);
      }
      setIsCreateListOpen(false);
      setActiveDestination('list-detail');
      showToast(`Created "${newList.title}"`);
    } catch (err) {
      console.error('Failed to create list:', err);
      showToast('Could not create list. Please try again.', { type: 'error' });
    }
  };

  // Phase 3: create a personal list from a starter template
  const handleUsePersonalTemplate = async (tpl) => {
    if (!user || !tpl) return;
    const now = new Date().toISOString();
    const newList = {
      owner_id: user.uid,
      title: tpl.title,
      description: tpl.description || '',
      color: tpl.color || 'terracotta',
      icon: tpl.icon || 'layers',
      created_at: now,
      updated_at: now,
    };

    try {
      let newId;
      if (isLocalMode) {
        newId = `local-list-${Date.now()}`;
        setLists((prev) => [...prev, { id: newId, ...newList }]);
        setTasks((prev) => [
          ...prev,
          ...tpl.tasks.map((title, idx) => ({
            id: `local-task-${Date.now()}-${idx}`,
            list_id: newId,
            title,
            notes: '',
            status: 'active',
            assignee_id: null,
            due_date: null,
            due_at: null,
            position: (idx + 1) * 1000,
            completed_at: null,
            created_at: now,
            updated_at: now,
          })),
        ]);
      } else {
        const listsCol = collection(db, 'artifacts', appId, 'users', user.uid, 'lists');
        const ref = await addDoc(listsCol, newList);
        newId = ref.id;
        const batch = writeBatch(db);
        const tasksCol = collection(db, 'artifacts', appId, 'users', user.uid, 'tasks');
        tpl.tasks.forEach((title, idx) => {
          batch.set(doc(tasksCol), {
            list_id: newId,
            title,
            notes: '',
            status: 'active',
            assignee_id: null,
            due_date: null,
            due_at: null,
            position: (idx + 1) * 1000,
            completed_at: null,
            created_at: now,
            updated_at: now,
          });
        });
        await batch.commit();
      }
      setSelectedListId(newId);
      setActiveDestination('list-detail');
      showToast(`Created "${newList.title}" from template`);
    } catch (err) {
      console.error('Failed to create list from template:', err);
      showToast('Could not create list from template.', { type: 'error' });
    }
  };

  const handleUpdateList = async (listId, updates) => {
    if (!user || !listId) return;
    const target = lists.find((l) => l.id === listId);
    if (!target) return;
    const now = new Date().toISOString();
    const payload = { ...updates, updated_at: now };

    try {
      if (isLocalMode) {
        setLists((prev) => prev.map((l) => (l.id === listId ? { ...l, ...payload } : l)));
      } else if (target.is_shared) {
        await updateDoc(doc(db, 'artifacts', appId, 'sharedLists', listId), payload);
      } else {
        await updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'lists', listId), payload);
      }
    } catch (err) {
      console.error('Failed to update list:', err);
      showToast('Failed to save list changes.', { type: 'error' });
    }
  };

  const handleDeleteList = async (listId) => {
    if (!user || !listId) return;
    const targetList = lists.find((l) => l.id === listId);
    const listTasks = tasks.filter((t) => t.list_id === listId);
    if (!targetList) return;

    try {
      if (isLocalMode) {
        setLists((prev) => prev.filter((l) => l.id !== listId));
        setTasks((prev) => prev.filter((t) => t.list_id !== listId));
      } else {
        const batch = writeBatch(db);
        if (targetList.is_shared) {
          batch.delete(doc(db, 'artifacts', appId, 'sharedLists', listId));
        } else {
          batch.delete(doc(db, 'artifacts', appId, 'users', user.uid, 'lists', listId));
        }
        listTasks.forEach((t) => {
          if (t.is_shared) {
            batch.delete(doc(db, 'artifacts', appId, 'sharedTasks', t.id));
          } else {
            batch.delete(doc(db, 'artifacts', appId, 'users', user.uid, 'tasks', t.id));
          }
        });
        await batch.commit();
      }

      if (selectedListId === listId) {
        setSelectedListId(null);
        setActiveDestination('lists');
      }

      showToast(`Deleted "${targetList.title}"`, {
        onUndo: async () => {
          if (isLocalMode) {
            setLists((prev) => [...prev, targetList]);
            setTasks((prev) => [...prev, ...listTasks]);
          } else {
            const batch = writeBatch(db);
            const { id: lId, ...lData } = targetList;
            if (targetList.is_shared) {
              batch.set(doc(db, 'artifacts', appId, 'sharedLists', lId), lData);
            } else {
              batch.set(doc(db, 'artifacts', appId, 'users', user.uid, 'lists', lId), lData);
            }
            listTasks.forEach((t) => {
              const { id: tId, ...tData } = t;
              if (t.is_shared) {
                batch.set(doc(db, 'artifacts', appId, 'sharedTasks', tId), tData);
              } else {
                batch.set(doc(db, 'artifacts', appId, 'users', user.uid, 'tasks', tId), tData);
              }
            });
            await batch.commit();
          }
        },
      });
    } catch (err) {
      console.error('Failed to delete list:', err);
      showToast('Could not delete list.', { type: 'error' });
    }
  };

  const handleAddTasks = async (listId, rawTitles, extraFields = {}) => {
    if (!user || !listId || !Array.isArray(rawTitles)) return;
    const cleaned = rawTitles
      .map((line) => line.replace(/^[-*•\d.)\s]+/, '').trim())
      .filter(Boolean);
    if (cleaned.length === 0) return;

    const now = new Date().toISOString();
    const existingPositions = tasks
      .filter((t) => t.list_id === listId)
      .map((t) => t.position ?? 0);
    let nextPos = existingPositions.length > 0 ? Math.max(...existingPositions) + 1000 : 1000;

    const newTaskItems = cleaned.map((title) => {
      const item = {
        list_id: listId,
        title,
        notes: '',
        status: 'active',
        assignee_id: null,
        due_date: extraFields.due_date || null,
        due_at: extraFields.due_at || null,
        position: nextPos,
        completed_at: null,
        remind_at: null,
        created_at: now,
        updated_at: now,
      };
      nextPos += 1000;
      return item;
    });

    try {
      if (isLocalMode) {
        const withIds = newTaskItems.map((item, idx) => ({
          id: `local-task-${Date.now()}-${idx}`,
          ...item,
        }));
        setTasks((prev) => [...prev, ...withIds]);
      } else {
        const targetList = lists.find((l) => l.id === listId);
        const batch = writeBatch(db);
        if (targetList && targetList.is_shared) {
          const sharedCol = collection(db, 'artifacts', appId, 'sharedTasks');
          newTaskItems.forEach((item) => {
            batch.set(doc(sharedCol), {
              ...item,
              is_shared: true,
              members: targetList.members || [],
            });
          });
        } else {
          const tasksCol = collection(db, 'artifacts', appId, 'users', user.uid, 'tasks');
          newTaskItems.forEach((item) => {
            batch.set(doc(tasksCol), item);
          });
        }
        await batch.commit();
      }
      if (cleaned.length > 1) {
        showToast(`Added ${cleaned.length} tasks`);
      }
    } catch (err) {
      console.error('Failed to add tasks:', err);
      showToast('Failed to save tasks. Please retry.', {
        type: 'error',
        onRetry: () => handleAddTasks(listId, rawTitles, extraFields),
      });
    }
  };

  const handleUpdateTask = async (taskId, updates) => {
    if (!user || !taskId) return;
    const target = tasks.find((t) => t.id === taskId);
    const now = new Date().toISOString();
    const payload = { ...updates, updated_at: now };

    try {
      if (isLocalMode) {
        setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, ...payload } : t)));
      } else if (target && target.is_shared) {
        await updateDoc(doc(db, 'artifacts', appId, 'sharedTasks', taskId), payload);
      } else {
        await updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'tasks', taskId), payload);
      }
    } catch (err) {
      console.error('Failed to update task:', err);
      showToast('Could not save task changes.', { type: 'error' });
    }
  };

  const handleToggleTaskStatus = async (task) => {
    if (!user || !task) return;
    const wasCompleted = task.status === 'completed';
    const nextStatus = wasCompleted ? 'active' : 'completed';
    const now = new Date().toISOString();
    const updates = {
      status: nextStatus,
      completed_at: nextStatus === 'completed' ? now : null,
      updated_at: now,
    };

    try {
      if (isLocalMode) {
        setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, ...updates } : t)));
      } else if (task.is_shared) {
        await updateDoc(doc(db, 'artifacts', appId, 'sharedTasks', task.id), updates);
      } else {
        await updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'tasks', task.id), updates);
      }

      // Check for subtle one-time celebration when a non-empty list reaches 100%
      if (nextStatus === 'completed') {
        const siblingTasks = tasks.filter((t) => t.list_id === task.list_id);
        const allWillBeDone =
          siblingTasks.length > 0 &&
          siblingTasks.every((t) => (t.id === task.id ? true : t.status === 'completed'));

        if (allWillBeDone && !celebratedListIdsRef.current.has(task.list_id)) {
          celebratedListIdsRef.current.add(task.list_id);
          setCelebratingListId(task.list_id);
          setTimeout(() => {
            setCelebratingListId((curr) => (curr === task.list_id ? null : curr));
          }, 4000);
        }

        showToast(`Completed "${task.title}"`, {
          onUndo: () => handleUpdateTask(task.id, { status: 'active', completed_at: null }),
        });
      }
    } catch (err) {
      console.error('Failed to toggle task:', err);
      showToast('Could not update task status.', {
        type: 'error',
        onRetry: () => handleToggleTaskStatus(task),
      });
    }
  };

  const handleDeleteTask = async (task) => {
    if (!user || !task) return;
    if (selectedTaskId === task.id) setSelectedTaskId(null);

    try {
      if (isLocalMode) {
        setTasks((prev) => prev.filter((t) => t.id !== task.id));
      } else if (task.is_shared) {
        await deleteDoc(doc(db, 'artifacts', appId, 'sharedTasks', task.id));
      } else {
        await deleteDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'tasks', task.id));
      }

      showToast(`Deleted "${task.title}"`, {
        onUndo: async () => {
          const { id: tId, ...tData } = task;
          if (isLocalMode) {
            setTasks((prev) => [...prev, task]);
          } else {
            await writeBatch(db)
              .set(
                task.is_shared
                  ? doc(db, 'artifacts', appId, 'sharedTasks', tId)
                  : doc(db, 'artifacts', appId, 'users', user.uid, 'tasks', tId),
                tData
              )
              .commit();
          }
        },
      });
    } catch (err) {
      console.error('Failed to delete task:', err);
      showToast('Could not delete task.', { type: 'error' });
    }
  };
  // 3A2. SHARING (Phase 2): migrate lists between personal and shared collections
  // ==========================================================================
  const migrateListToShared = async (listId, memberUids) => {
    if (isLocalMode) return;
    const now = new Date().toISOString();
    const list = lists.find((l) => l.id === listId);
    if (!list) throw new Error('List not found');
    const listTasks = tasks.filter((t) => t.list_id === listId);
    const batch = writeBatch(db);
    const { id: lId, ...listData } = list;
    batch.set(doc(db, 'artifacts', appId, 'sharedLists', lId), {
      ...listData,
      is_shared: true,
      members: memberUids,
      updated_at: now,
    });
    listTasks.forEach((t) => {
      const { id: tId, ...tData } = t;
      batch.set(doc(db, 'artifacts', appId, 'sharedTasks', tId), {
        ...tData,
        is_shared: true,
        members: memberUids,
      });
      batch.delete(doc(db, 'artifacts', appId, 'users', user.uid, 'tasks', tId));
    });
    batch.delete(doc(db, 'artifacts', appId, 'users', user.uid, 'lists', lId));
    await batch.commit();
  };

  const migrateListToPersonal = async (listId) => {
    if (isLocalMode) return;
    const now = new Date().toISOString();
    const list = lists.find((l) => l.id === listId);
    if (!list) throw new Error('List not found');
    const listTasks = tasks.filter((t) => t.list_id === listId);
    const batch = writeBatch(db);
    const { id: lId, is_shared: _dropShared, members: _dropMembers, ...listData } = list;
    batch.set(doc(db, 'artifacts', appId, 'users', user.uid, 'lists', lId), {
      ...listData,
      updated_at: now,
    });
    listTasks.forEach((t) => {
      const { id: tId, is_shared: _dropT, members: _dropTM, ...tData } = t;
      batch.set(doc(db, 'artifacts', appId, 'users', user.uid, 'tasks', tId), tData);
      batch.delete(doc(db, 'artifacts', appId, 'sharedTasks', tId));
    });
    batch.delete(doc(db, 'artifacts', appId, 'sharedLists', lId));
    await batch.commit();
  };

  const handleAddShareMember = async (listId, memberUid) => {
    if (!user || !listId) return;
    const uid = (memberUid || '').trim();
    const list = lists.find((l) => l.id === listId);
    if (!list || !uid) return;
    if (uid === user.uid || (list.members || []).includes(uid)) {
      showToast('That collaborator already has access.');
      return;
    }

    try {
      if (isLocalMode) {
        showToast('Sharing needs cloud sync. Connect Firebase to enable multi-user lists.', {
          type: 'error',
        });
        return;
      }
      if (list.is_shared) {
        const nextMembers = [...(list.members || []), uid];
        await updateDoc(doc(db, 'artifacts', appId, 'sharedLists', listId), {
          members: arrayUnion(uid),
          updated_at: new Date().toISOString(),
        });
        const listTasks = tasks.filter((t) => t.list_id === listId && t.is_shared);
        if (listTasks.length > 0) {
          const batch = writeBatch(db);
          listTasks.forEach((t) => {
            batch.update(doc(db, 'artifacts', appId, 'sharedTasks', t.id), {
              members: nextMembers,
            });
          });
          await batch.commit();
        }
      } else {
        await migrateListToShared(listId, [user.uid, uid]);
      }
      showToast(`Shared "${list.title}" with ${formatMemberLabel(uid, memberLookup, user.uid, currentUserDisplayName)}`);
    } catch (err) {
      console.error('Failed to share list:', err);
      showToast('Could not share this list. Check Firestore rules.', { type: 'error' });
    }
  };

  const handleRemoveShareMember = async (listId, memberUid) => {
    if (isLocalMode) return;
    if (!user || !listId) return;
    const list = lists.find((l) => l.id === listId);
    if (!list || !list.is_shared) return;

    try {
      const remaining = (list.members || []).filter((m) => m !== memberUid);
      if (remaining.length <= 1) {
        await migrateListToPersonal(listId);
        showToast('Sharing turned off. List moved back to your lists.');
      } else {
        await removeSharedListMember({
          db,
          appId,
          listId,
          ownerUid: user.uid,
          memberUid,
        });
        showToast('Collaborator removed.');
      }
    } catch (err) {
      console.error('Failed to remove collaborator:', err);
      showToast('Could not remove collaborator.', { type: 'error' });
    }
  };

  // ==========================================================================
  // 3B. STORE OPERATIONS MUTATIONS (Stores, Runs, Responses, Issues, Handoffs)
  // ==========================================================================  // ==========================================================================
  // 3B. STORE OPERATIONS MUTATIONS (Stores, Runs, Responses, Issues, Handoffs)
  // ==========================================================================
  const enterDemoMode = () => {
    const demoUid = 'demo-user';
    const storeSeed = buildStoreOpsDemoSeed(demoUid);
    const listSeed = buildDemoSeedData(demoUid);
    demoModeRef.current = true;
    setDemoMode(true);
    setIsLocalMode(true);
    setUser({ uid: demoUid, displayName: 'Demo Manager', isAnonymous: true, isDemo: true } as any);
    setStores(storeSeed.stores as any);
    setRuns(storeSeed.runs as any);
    setIssues(storeSeed.issues as any);
    setLists(listSeed.lists as any);
    setTasks(listSeed.tasks as any);
    setSelectedStoreId(storeSeed.stores[0].id);
    setActiveOpsRole('manager');
    setActiveDestination('store-ops');
    setLoadingData(false);
    setAuthReady(true);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('demo', '1');
      window.history.replaceState(null, '', url.toString());
    } catch {
      /* non-browser environment */
    }
  };

  const exitDemoMode = () => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('demo');
      window.location.replace(url.toString());
    } catch {
      window.location.reload();
    }
  };

  // Shareable demo link: /?demo=1 opens straight into the sample store.
  useEffect(() => {
    try {
      if (new URLSearchParams(window.location.search).get('demo') === '1') enterDemoMode();
    } catch {
      /* non-browser environment */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLoadStoreDemo = async () => {
    if (!user) return;
    const { stores: demoStores, runs: demoRuns, issues: demoIssues } = buildStoreOpsDemoSeed(
      user.uid
    );
    try {
      if (isLocalMode) {
        setStores((prev) => {
          const ids = new Set(prev.map((s) => s.id));
          return [...prev, ...demoStores.filter((s) => !ids.has(s.id))];
        });
        setRuns((prev) => {
          const ids = new Set(prev.map((r) => r.id));
          return [...prev, ...demoRuns.filter((r) => !ids.has(r.id))];
        });
        setIssues((prev) => {
          const ids = new Set(prev.map((i) => i.id));
          return [...prev, ...demoIssues.filter((i) => !ids.has(i.id))];
        });
      } else {
        showToast('Demo data is only available in local demo mode.', { type: 'error' });
        return;
      }
      setSelectedStoreId(demoStores[0].id);
      showToast('Loaded demo store workspace with handoff issues');
    } catch (err) {
      console.error('Failed to load store demo:', err);
      showToast('Could not load store demo workspace.', { type: 'error' });
    }
  };

  const handleCreateStore = async ({ name, timezone, code }) => {
    if (!user || !name.trim()) return;
    const now = new Date().toISOString();
    const payload = {
      owner_id: user.uid,
      name: name.trim(),
      code: (code || 'STORE').trim().toUpperCase(),
      timezone: timezone || 'America/New_York',
      shift_label: 'Full Day',
      created_at: now,
    };

    try {
      if (isLocalMode) {
        const id = `local-store-${Date.now()}`;
        setStores((prev) => [...prev, { id, ...payload }]);
        setSelectedStoreId(id);
      } else {
        const storeId = `s_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const createArgs = {
          db,
          appId,
          uid: user.uid,
          storeId,
          payload,
          displayName: user.displayName || '',
          email: user.email || '',
        };
        try {
          await createStoreWithOwner({ ...createArgs, templates: starterTemplatesFor(storeId) });
        } catch (seedErr: any) {
          // Rules that predate store templates reject the seeded batch. The batch
          // is atomic (nothing was written), so create the store without seeds;
          // it then runs on the built-in starter templates (v1).
          if (seedErr?.code !== 'permission-denied') throw seedErr;
          console.warn('Template seeding rejected by rules; creating store without seeded templates.');
          await createStoreWithOwner(createArgs);
        }
        pendingStoreSelectionRef.current = storeId;
        setSelectedStoreId(storeId);
      }
      showToast(`Added store "${payload.name}"`);
    } catch (err) {
      console.error('Failed to create store:', err);
      showToast('Could not create store.', { type: 'error' });
    }
  };

  // Owner/manager mints an invitation; the token is only ever shown to the
  // creator (it is never publicly readable in Firestore).
  const handleCreateInvite = async (role = 'team') => {
    if (!user || isLocalMode || !selectedStoreId) return;
    try {
      const token = await createInvite({ db, appId, uid: user.uid, storeId: selectedStoreId, role });
      setInvitePanelCode(token);
      showToast('Invite created — share the code with your teammate');
    } catch (err) {
      console.error('Failed to create invite:', err);
      showToast('Could not create invite.', { type: 'error' });
    }
  };

  // Redeem flow: atomic rules-checked redeem (membership + mirror + invite
  // update in one batch), then confirm with the store name.
  const handleRedeemInvite = async (rawCode: string) => {
    if (!user || isLocalMode) return { ok: false, error: 'Invite codes only work in the signed-in app.' };
    const token = (rawCode || '').trim();
    if (!token) return { ok: false, error: 'Enter an invite code.' };
    try {
      const joined = await joinStoreWithInvite({
        db,
        appId,
        uid: user.uid,
        token,
        displayName: user.displayName || '',
        email: user.email || '',
      });
      const roleDisplay = joined.role === 'team' ? 'team member' : joined.role;
      showToast(`Joined "${joined.storeName}" as ${roleDisplay}`);
      pendingStoreSelectionRef.current = joined.storeId;
      setSelectedStoreId(joined.storeId);
      setActiveDestination('store-ops');
      return { ok: true };
    } catch (err: any) {
      if (err?.code === 'not-found') return { ok: false, error: 'That invite code does not exist.' };
      console.error('Failed to redeem invite:', err);
      const denied = err?.code === 'permission-denied';
      return {
        ok: false,
        error: denied
          ? 'That invite is invalid, expired, or already used.'
          : 'Could not redeem invite. Check your connection and retry.',
      };
    }
  };

  const handleRemoveStoreMember = async (memberUid: string) => {
    if (!user || isLocalMode || !selectedStoreId || !memberUid) return;
    if (myStoreRole !== 'owner' && myStoreRole !== 'manager') return;
    try {
      await removeStoreMember({ db, appId, storeId: selectedStoreId, uid: memberUid });
      showToast('Removed member from store');
    } catch (err) {
      console.error('Failed to remove store member:', err);
      showToast('Could not remove member.', { type: 'error' });
    }
  };

  const handleChangeStoreMemberRole = async (memberUid: string, nextRole: string) => {
    if (!user || isLocalMode || !selectedStoreId || !memberUid) return;
    if (myStoreRole !== 'owner') return;
    try {
      await changeMemberRole({ db, appId, storeId: selectedStoreId, uid: memberUid, role: nextRole });
      showToast(`Updated member role to ${nextRole === 'team' ? 'Team member' : 'Manager'}`);
    } catch (err) {
      console.error('Failed to update member role:', err);
      showToast('Could not update member role.', { type: 'error' });
    }
  };

  const getStoreTemplates = (storeId: string | null | undefined): StoreTemplate[] =>
    storeId ? resolveStoreTemplates(storeId, savedTemplatesByStore[storeId] || []) : [];

  const templateActor = () => ({
    uid: user?.uid || '',
    name: user ? derivePersonName({ displayName: user.displayName, email: user.email }) : '',
  });

  // Owner/manager saves an edited template as version N+1. Existing runs are
  // untouched: each run carries its own template_snapshot.
  const handleSaveTemplate = async (storeId: string, draft: StoreTemplate) => {
    if (!user || !storeId) return { ok: false, error: 'Not signed in.' };
    if (!canEditTemplates) return { ok: false, error: 'Only an owner or manager can edit checklists.' };
    const current = getStoreTemplates(storeId).find((t) => t.id === draft.id);
    const nowIso = new Date().toISOString();
    try {
      if (!current) {
        const created = { ...draft, store_id: storeId, version: 1, created_at: nowIso, created_by: user.uid,
          updated_at: nowIso, updated_by: user.uid, updated_by_name: templateActor().name };
        if (isLocalMode) {
          setSavedTemplatesByStore((prev) => ({ ...prev, [storeId]: [...(prev[storeId] || []), created] }));
        } else {
          await createTemplate({ db, appId, storeId, template: created });
        }
        showToast(`Created "${created.title}"`);
        return { ok: true };
      }
      const next = buildNextVersion(current, draft, templateActor(), nowIso);
      if (isLocalMode) {
        setSavedTemplatesByStore((prev) => ({
          ...prev,
          [storeId]: [...(prev[storeId] || []).filter((t) => t.id !== next.id), next],
        }));
      } else {
        await saveTemplateVersion({ db, appId, storeId, previous: current, next });
      }
      showToast(`Saved "${next.title}" as v${next.version}`);
      return { ok: true };
    } catch (err: any) {
      console.error('Failed to save template:', err);
      const msg = err?.code === 'permission-denied'
        ? 'Someone saved a newer version first, or you no longer have edit access. Close and reopen the editor.'
        : 'Could not save the checklist. Please retry.';
      return { ok: false, error: msg };
    }
  };

  const handleDuplicateTemplate = (storeId: string, source: StoreTemplate) => {
    if (!canEditTemplates) return;
    const copy = duplicateTemplate(source, {
      id: makeTemplateId('custom'),
      storeId,
      actor: templateActor(),
      nowIso: new Date().toISOString(),
    });
    setTemplateEditorState({ template: copy, mode: 'create' });
  };

  const handleNewCustomTemplate = (storeId: string) => {
    if (!canEditTemplates) return;
    const tpl = newCustomTemplate({
      id: makeTemplateId('custom'),
      title: 'Mid-day check',
      storeId,
      actor: templateActor(),
      nowIso: new Date().toISOString(),
    });
    setTemplateEditorState({ template: tpl, mode: 'create' });
  };

  const handleDeleteCustomTemplate = async (storeId: string, tpl: StoreTemplate) => {
    if (!canEditTemplates || templateKind(tpl) !== 'custom') return;
    try {
      if (isLocalMode) {
        setSavedTemplatesByStore((prev) => ({
          ...prev,
          [storeId]: (prev[storeId] || []).filter((t) => t.id !== tpl.id),
        }));
      } else {
        await deleteCustomTemplate({ db, appId, storeId, templateId: tpl.id });
      }
      showToast(`Deleted "${tpl.title}". Past runs keep their copy.`);
    } catch (err) {
      console.error('Failed to delete template:', err);
      showToast('Could not delete the checklist.', { type: 'error' });
    }
  };

  const handleStartChecklistRun = async ({
    storeId,
    templateId,
    operationalDate,
    shiftLabel,
    knownRunIds = [],
  }: {
    storeId: string;
    templateId: string;
    operationalDate: string;
    shiftLabel?: string;
    knownRunIds?: string[];
  }) => {
    if (!user || !storeId) return;
    const store = stores.find((s) => s.id === storeId);
    const template = getStoreTemplates(storeId).find((t) => t.id === templateId);
    if (!store || !template) {
      setStartRunModalType(null);
      showToast('This checklist is no longer available. Nothing was started.', { type: 'error' });
      return;
    }
    const type = templateKind(template);

    const now = new Date().toISOString();
    const actorName = derivePersonName({ displayName: user.displayName, email: user.email });
    const newRun = {
      store_id: store.id,
      store_name: store.name,
      store_timezone: store.timezone,
      operational_date: operationalDate,
      shift_label: (shiftLabel || defaultShiftLabel(template)).trim(),
      type,
      template_id: template.id,
      template_version: template.version || 1,
      // Deep copy snapshot so future template edits do not alter this run
      template_snapshot: JSON.parse(JSON.stringify(template)),
      status: 'in_progress',
      started_by: user.uid,
      started_by_name: actorName,
      started_at: now,
      submitted_at: null,
      submitted_by_name: null,
      outcome: null,
      reopen_history: [],
      responses: {},
    };

    try {
      const nextId = nextRunId(newRun, knownRunIds);
      if (!nextId) {
        showToast('No more runs of this checklist can be started for this date.', { type: 'error' });
        return;
      }
      let resumed = false;
      if (isLocalMode) {
        resumed = runs.some((r) => r.id === nextId);
        setRuns((prev) => (prev.some((r) => r.id === nextId) ? prev : [{ id: nextId, ...newRun }, ...prev]));
      } else {
        ({ resumed } = await startRun({ db, appId, storeId, run: newRun, knownRunIds }));
      }
      setStartedRun({ id: nextId, storeId });
      setActiveRunId(nextId);
      setStartRunModalType(null);
      setActiveDestination('run-detail');
      showToast(
        resumed
          ? `${template.title} was already started for ${store.name}. Opened that run.`
          : `Started ${template.title} for ${store.name}`
      );
    } catch (err) {
      console.error('Failed to start checklist run:', err);
      showToast('Could not start checklist run. Please retry.', { type: 'error' });
    }
  };

  const handleUpdateRunResponse = async (
    runId: string,
    itemId: string,
    responsePatch: Record<string, any>
  ) => {
    if (!user || !runId) return;
    const targetRun = runs.find((r) => r.id === runId);
    if (!targetRun || targetRun.status === 'submitted') return;

    const now = new Date().toISOString();
    const actorName = derivePersonName({ displayName: user.displayName, email: user.email });
    const existingResp = targetRun.responses?.[itemId] || {};
    // Only these fields are sent to the server, so an answer from a phone that
    // has not seen a waiver yet cannot erase it (L10b).
    const changes: Record<string, any> = {
      ...responsePatch,
      updated_by: user.uid,
      updated_by_name: actorName,
      updated_at: now,
    };
    if (responsePatch.waived) {
      changes.waiver_actor = isLocalMode ? 'Manager (Current Session)' : user.uid;
      changes.waiver_actor_name = actorName;
      changes.waiver_at = Date.now();
    }
    const nextResp: Record<string, any> = { ...existingResp, ...changes };
    if (!nextResp.waived) {
      delete nextResp.waived;
      delete nextResp.waiver_reason;
      delete nextResp.waiver_actor;
      delete nextResp.waiver_actor_name;
      delete nextResp.waiver_at;
    }

    const nextResponses = {
      ...(targetRun.responses || {}),
      [itemId]: nextResp,
    };

    // Find template item metadata to sync store-level issue without duplicates
    let templateItem = null;
    for (const sec of targetRun.template_snapshot?.sections || []) {
      const found = (sec.items || []).find((it) => it.id === itemId);
      if (found) {
        templateItem = found;
        break;
      }
    }

    const unfavorable = templateItem ? isItemResponseUnfavorable(templateItem, nextResp) : false;
    const hasNote = Boolean(
      (nextResp.issue_note && nextResp.issue_note.trim().length > 0) ||
        (nextResp.issue_title && nextResp.issue_title.trim().length > 0)
    );
    const isFlaggedNextOpening = Boolean(nextResp.flagged_for_next_opening);
    const isExplicitlyLinked = Boolean(nextResp.linked_issue_id);
    const shouldHaveIssue =
      unfavorable || hasNote || isFlaggedNextOpening || Boolean(nextResp.report_problem_open);

    // If user explicitly linked an existing store issue, reference it rather than creating a duplicate
    const linkedExistingIssue = isExplicitlyLinked
      ? issues.find((iss) => iss.id === nextResp.linked_issue_id)
      : null;

    const existingIssue =
      linkedExistingIssue ||
      issues.find(
        (iss) => iss.source_run_id === runId && iss.source_item_id === itemId
      );

    const computedTitle =
      nextResp.issue_title && nextResp.issue_title.trim().length > 0
        ? nextResp.issue_title.trim()
        : hasNote
        ? nextResp.issue_note.trim()
        : templateItem
        ? `${templateItem.title} (${
            nextResp.value === 'no'
              ? 'Problem reported'
              : typeof nextResp.value === 'number'
              ? `Count: ${nextResp.value}`
              : 'Flagged'
          })`
        : 'Reported issue';

    const computedDescription =
      nextResp.issue_note && nextResp.issue_note.trim().length > 0
        ? nextResp.issue_note.trim()
        : templateItem?.title || '';

    const computedBlocking =
      typeof nextResp.blocks_opening === 'boolean'
        ? nextResp.blocks_opening
        : Boolean(templateItem?.blocking);

    const computedWorkaround = (nextResp.workaround || '').trim();
    const computedOwner = (nextResp.owner_name || '').trim();

    try {
      if (isLocalMode) {
        setRuns((prev) =>
          prev.map((r) => (r.id === runId ? { ...r, responses: nextResponses } : r))
        );

        if (linkedExistingIssue) {
          const isOwnCurrentItemIssue =
            linkedExistingIssue.source_run_id === runId &&
            linkedExistingIssue.source_item_id === itemId;
          // Reference existing issue & append runId to linked_run_ids without duplicating.
          // Only rename title/description when the issue belongs to this run+item (never rename issues linked from earlier shifts).
          setIssues((prev) =>
            prev.map((iss) => {
              if (iss.id !== linkedExistingIssue.id) return iss;
              const nextLinkedRuns = Array.from(
                new Set([...(iss.linked_run_ids || [iss.source_run_id]), runId].filter(Boolean))
              );
              return {
                ...iss,
                ...issueSyncPatch(iss.status, {
                  ...(isOwnCurrentItemIssue
                    ? {
                        title: computedTitle,
                        description: computedDescription,
                        flagged_for_next_opening:
                          targetRun.type === 'closing' ? true : isFlaggedNextOpening,
                      }
                    : {}),
                  linked_run_ids: nextLinkedRuns,
                  workaround: computedWorkaround || iss.workaround || '',
                  owner_name: computedOwner || iss.owner_name || '',
                  assignee_name: computedOwner || iss.assignee_name || '',
                  blocking: computedBlocking || Boolean(iss.blocking),
                }),
              };
            })
          );
        } else if (shouldHaveIssue && templateItem) {
          if (existingIssue) {
            setIssues((prev) =>
              prev.map((iss) =>
                iss.id === existingIssue.id
                  ? {
                      ...iss,
                      ...issueSyncPatch(iss.status, {
                        title: computedTitle,
                        description: computedDescription,
                        workaround: computedWorkaround,
                        owner_name: computedOwner,
                        assignee_name: computedOwner,
                        blocking: computedBlocking,
                        flagged_for_next_opening: isFlaggedNextOpening,
                      }),
                    }
                  : iss
              )
            );
          } else {
            const newIssueId = `local-issue-${runId}-${itemId}`;
            nextResp.linked_issue_id = newIssueId;
            const newIssue = {
              id: newIssueId,
              store_id: targetRun.store_id,
              source_run_id: runId,
              source_run_label: `${
                runChecklistLabel(targetRun)
              } · ${targetRun.operational_date}`,
              source_item_id: itemId,
              linked_run_ids: [runId],
              title: computedTitle,
              description: computedDescription,
              workaround: computedWorkaround,
              blocking: computedBlocking,
              flagged_for_next_opening:
                targetRun.type === 'closing' ? true : isFlaggedNextOpening,
              status: 'open',
              owner_name: computedOwner,
              assignee_name: computedOwner,
              acknowledged_by: null,
              acknowledged_at: null,
              resolved_by: null,
              resolved_at: null,
              resolution_note: '',
              created_by: user.uid,
              created_by_name: actorName,
              created_at: now,
              reopen_history: [],
              updates: [],
            };
            setIssues((prev) => [newIssue, ...prev]);
          }
        } else if (!shouldHaveIssue && existingIssue && existingIssue.status === 'open' && existingIssue.source_run_id === runId) {
          setIssues((prev) => prev.filter((iss) => iss.id !== existingIssue.id));
        }
      } else {
        const batch = writeBatch(db);
        const readIssueStatus = (ref: ReturnType<typeof doc>) => async () =>
          (await getDoc(ref)).data()?.status as string | undefined;

        if (linkedExistingIssue) {
          const isOwnCurrentItemIssue =
            linkedExistingIssue.source_run_id === runId &&
            linkedExistingIssue.source_item_id === itemId;
          const issDoc = doc(
            db,
            'artifacts',
            appId,
            'stores',
            targetRun.store_id,
            'issues',
            linkedExistingIssue.id
          );
          const nextLinkedRuns = Array.from(
            new Set(
              [...(linkedExistingIssue.linked_run_ids || [linkedExistingIssue.source_run_id]), runId].filter(
                Boolean
              )
            )
          );
          batch.update(issDoc, await freshIssueSyncPatch(linkedExistingIssue.status, readIssueStatus(issDoc), {
            ...(isOwnCurrentItemIssue
              ? {
                  title: computedTitle,
                  description: computedDescription,
                  flagged_for_next_opening:
                    targetRun.type === 'closing' ? true : isFlaggedNextOpening,
                }
              : {}),
            linked_run_ids: nextLinkedRuns,
            workaround: computedWorkaround || linkedExistingIssue.workaround || '',
            owner_name: computedOwner || linkedExistingIssue.owner_name || '',
            assignee_name: computedOwner || linkedExistingIssue.assignee_name || '',
            blocking: computedBlocking || Boolean(linkedExistingIssue.blocking),
          }));
        } else if (shouldHaveIssue && templateItem) {
          if (existingIssue) {
            const issDoc = doc(db, 'artifacts', appId, 'stores', targetRun.store_id, 'issues', existingIssue.id);
            batch.update(issDoc, await freshIssueSyncPatch(existingIssue.status, readIssueStatus(issDoc), {
              title: computedTitle,
              description: computedDescription,
              workaround: computedWorkaround,
              owner_name: computedOwner,
              assignee_name: computedOwner,
              blocking: computedBlocking,
              flagged_for_next_opening: isFlaggedNextOpening,
            }));
          } else {
            const deterministicId = `iss_${runId}_${itemId}`;
            changes.linked_issue_id = deterministicId;
            const issDoc = doc(db, 'artifacts', appId, 'stores', targetRun.store_id, 'issues', deterministicId);
            batch.set(issDoc, {
              store_id: targetRun.store_id,
              source_run_id: runId,
              source_run_label: `${
                runChecklistLabel(targetRun)
              } · ${targetRun.operational_date}`,
              source_item_id: itemId,
              linked_run_ids: [runId],
              title: computedTitle,
              description: computedDescription,
              workaround: computedWorkaround,
              blocking: computedBlocking,
              flagged_for_next_opening:
                targetRun.type === 'closing' ? true : isFlaggedNextOpening,
              status: 'open',
              owner_name: computedOwner,
              assignee_name: computedOwner,
              acknowledged_by: null,
              acknowledged_at: null,
              resolved_by: null,
              resolved_at: null,
              resolution_note: '',
              created_by: user.uid,
              created_by_name: actorName,
              created_at: now,
              reopen_history: [],
              updates: [],
            });
          }
        } else if (
          !shouldHaveIssue &&
          existingIssue &&
          existingIssue.status === 'open' &&
          existingIssue.source_run_id === runId &&
          (isLocalMode || myStoreRole === 'owner' || myStoreRole === 'manager')
        ) {
          const issDoc = doc(db, 'artifacts', appId, 'stores', targetRun.store_id, 'issues', existingIssue.id);
          batch.delete(issDoc);
        }

        queueRunResponse(batch, {
          db, appId, storeId: targetRun.store_id, runId, itemId, changes,
        });
        await batch.commit();
      }
    } catch (err) {
      console.error('Failed to save response:', err);
      if ((err as { code?: string })?.code === 'permission-denied') {
        // The server refused it: sending the same write again cannot succeed.
        showToast(
          "Couldn't save that. Someone else may have changed this checklist. Check it and try again.",
          { type: 'error' }
        );
        return;
      }
      showToast('Failed to save response. Check connection.', {
        type: 'error',
        onRetry: () => handleUpdateRunResponse(runId, itemId, responsePatch),
      });
    }
  };

  // Store-level Issue Handoff Actions (Acknowledge is separate from Status; Resolve records resolution note; Reopen preserves history)
  const handleAcknowledgeIssue = async (issueId: string) => {
    if (!user || !issueId) return;
    const target = issues.find((i) => i.id === issueId);
    if (!target) return;
    const sid = target.store_id;
    if (!sid) return;
    const now = new Date().toISOString();
    const actorName = derivePersonName({ displayName: user.displayName, email: user.email });
    const updates = {
      // Keep status 'open' or 'in_progress' — acknowledging NEVER resolves or unblocks the issue
      status: target.status === 'open' ? 'in_progress' : target.status,
      acknowledged_by: actorName,
      acknowledged_by_uid: user.uid,
      acknowledged_at: now,
      updates: [
        ...(target.updates || []),
        {
          id: `upd-ack-${Date.now()}`,
          author_name: actorName,
          text: 'Acknowledged handoff from previous shift.',
          created_at: now,
        },
      ],
    };

    try {
      if (isLocalMode) {
        setIssues((prev) => prev.map((i) => (i.id === issueId ? { ...i, ...updates } : i)));
      } else {
        await acknowledgeIssue({ db, appId, issue: target, uid: user.uid, actorName, now });
      }
      showToast('Acknowledged handoff ("Seen" — issue remains active until resolved)');
    } catch (err) {
      console.error('Failed to acknowledge issue:', err);
      showToast('Could not acknowledge issue.', { type: 'error' });
    }
  };

  const handleAssignIssue = async (
    issueId: string,
    assigneeName: string,
    workaroundText?: string
  ) => {
    if (!user || !issueId) return;
    const isAuthorizedManager = isLocalMode
      ? activeOpsRole === 'manager'
      : myStoreRole === 'owner' || myStoreRole === 'manager';
    if (!isAuthorizedManager) {
      showToast('Only a manager or owner can assign issue owners.', { type: 'error' });
      return;
    }
    const target = issues.find((i) => i.id === issueId);
    if (!target) return;
    const sid = target.store_id;
    if (!sid) return;
    const cleanName = (assigneeName || '').trim();
    const patch: Record<string, any> = {
      owner_name: cleanName,
      assignee_name: cleanName,
    };
    if (typeof workaroundText === 'string') {
      patch.workaround = workaroundText.trim();
    }
    try {
      if (isLocalMode) {
        setIssues((prev) =>
          prev.map((i) => (i.id === issueId ? { ...i, ...patch } : i))
        );
      } else {
        await updateDoc(doc(db, 'artifacts', appId, 'stores', sid, 'issues', issueId), patch);
      }
      showToast(cleanName ? `Owner set to ${cleanName}` : 'Updated issue details');
    } catch (err) {
      console.error('Failed to assign issue:', err);
      showToast('Could not update issue owner.', { type: 'error' });
    }
  };

  const handleAddIssueUpdate = async (issueId: string, noteText: string) => {
    if (!user || !issueId || !noteText.trim()) return;
    const target = issues.find((i) => i.id === issueId);
    if (!target) return;
    const sid = target.store_id;
    if (!sid) return;
    const now = new Date().toISOString();
    const actorName = derivePersonName({ displayName: user.displayName, email: user.email });
    const nextUpdates = [
      ...(target.updates || []),
      {
        id: `upd-${Date.now()}`,
        author_name: actorName,
        text: noteText.trim(),
        created_at: now,
      },
    ];

    try {
      if (isLocalMode) {
        setIssues((prev) =>
          prev.map((i) => (i.id === issueId ? { ...i, updates: nextUpdates } : i))
        );
      } else {
        await addIssueUpdate({ db, appId, issue: target, actorName, text: noteText.trim(), now });
      }
      showToast('Added shift update');
    } catch (err) {
      console.error('Failed to add issue update:', err);
      showToast('Could not add update.', { type: 'error' });
    }
  };

  const handleResolveIssue = async (issueId: string, resolutionNote = '') => {
    if (!user || !issueId) return;
    const target = issues.find((i) => i.id === issueId);
    if (!target) return;
    const sid = target.store_id;
    if (!sid) return;
    const canResolveThisIssue = effectiveOpsRole === 'manager';
    if (!canResolveThisIssue) {
      showToast('Only a manager or owner can resolve this issue.', {
        type: 'error',
      });
      return;
    }
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const actorName = derivePersonName({ displayName: user.displayName, email: user.email });
    const cleanNote = resolutionNote.trim() || 'Issue verified fixed.';
    const updates = {
      status: 'resolved',
      resolved_by: isLocalMode ? actorName : user.uid,
      resolved_by_name: actorName,
      resolved_at: nowMs,
      resolved_note: cleanNote,
      resolution_note: cleanNote,
      updates: [
        ...(target.updates || []),
        {
          id: `upd-res-${nowMs}`,
          author_name: actorName,
          text: `Resolved: ${cleanNote}`,
          created_at: nowIso,
        },
      ],
    };

    try {
      if (isLocalMode) {
        setIssues((prev) => prev.map((i) => (i.id === issueId ? { ...i, ...updates } : i)));
      } else {
        await resolveIssue({ db, appId, issue: target, uid: user.uid, actorName, note: cleanNote, nowMs });
      }
      showToast('Issue resolved — history and run links preserved');
    } catch (err) {
      console.error('Failed to resolve issue:', err);
      showToast('Could not resolve issue.', { type: 'error' });
    }
  };

  const handleReopenIssue = async (issueId: string, reason = '') => {
    if (!user || !issueId || !reason.trim()) return;
    const target = issues.find((i) => i.id === issueId);
    if (!target) return;
    const sid = target.store_id;
    if (!sid) return;
    const canReopenThisIssue = effectiveOpsRole === 'manager';
    if (!canReopenThisIssue) {
      showToast('Only a manager or owner can reopen this issue.', {
        type: 'error',
      });
      return;
    }
    const now = new Date().toISOString();
    const actorName = derivePersonName({ displayName: user.displayName, email: user.email });
    const cleanReason = reason.trim();
    const reopenEntry = {
      reopened_at: now,
      reopened_by: actorName,
      reopened_by_uid: user.uid,
      reason: cleanReason,
      previous_resolved_at: target.resolved_at,
      previous_resolution_note: target.resolution_note || target.resolved_note,
    };
    const updates = {
      status: 'open',
      resolved_by: null,
      resolved_by_name: null,
      resolved_at: null,
      reopened_reason: cleanReason,
      reopen_history: [...(target.reopen_history || []), reopenEntry],
      updates: [
        ...(target.updates || []),
        {
          id: `upd-reopen-${Date.now()}`,
          author_name: actorName,
          text: `Reopened issue: ${cleanReason}`,
          created_at: now,
        },
      ],
    };

    try {
      if (isLocalMode) {
        setIssues((prev) => prev.map((i) => (i.id === issueId ? { ...i, ...updates } : i)));
      } else {
        await reopenIssue({ db, appId, issue: target, uid: user.uid, actorName, reason: cleanReason, now });
      }
      showToast('Reopened issue and restored active tracking');
    } catch (err) {
      console.error('Failed to reopen issue:', err);
      showToast('Could not reopen issue.', { type: 'error' });
    }
  };

  const handleCreateManualStoreIssue = async ({
    storeId,
    title,
    details,
    workaround,
    ownerName,
    blocking,
    flaggedForOpening,
  }: {
    storeId: string;
    title: string;
    details?: string;
    workaround?: string;
    ownerName?: string;
    blocking?: boolean;
    flaggedForOpening?: boolean;
  }) => {
    if (!user || !storeId || !title.trim()) return;
    const now = new Date().toISOString();
    const actorName = derivePersonName({ displayName: user.displayName, email: user.email });
    const newIssue = {
      store_id: storeId,
      source_run_id: null,
      source_run_label: 'Direct store report',
      source_item_id: null,
      linked_run_ids: [],
      title: title.trim(),
      description: (details || '').trim(),
      workaround: (workaround || '').trim(),
      blocking: Boolean(blocking),
      flagged_for_next_opening: Boolean(flaggedForOpening),
      status: 'open',
      owner_name: (ownerName || '').trim(),
      assignee_name: (ownerName || '').trim(),
      acknowledged_by: null,
      acknowledged_at: null,
      resolved_by: null,
      resolved_by_name: null,
      resolved_at: null,
      resolved_note: '',
      resolution_note: '',
      created_by: user.uid,
      created_by_name: actorName,
      created_at: now,
      reopen_history: [],
      updates: [],
    };

    try {
      if (isLocalMode) {
        setIssues((prev) => [{ id: `local-issue-${Date.now()}`, ...newIssue }, ...prev]);
      } else {
        await addDoc(collection(db, 'artifacts', appId, 'stores', storeId, 'issues'), newIssue);
      }
      showToast('Recorded store issue');
    } catch (err) {
      console.error('Failed to create store issue:', err);
      showToast('Could not record issue.', { type: 'error' });
    }
  };

  const handleSubmitChecklistRun = async (runId: string) => {
    if (!user || !runId) return;
    const targetRun = runs.find((r) => r.id === runId);
    if (!targetRun) return;

    const storeScopedIssues = issues.filter((i) => i.store_id === targetRun.store_id);
    const evaluation = evaluateChecklistRun(targetRun, storeScopedIssues);
    if (!evaluation.canSubmit) {
      showToast('Complete or waive all required items before submitting.', { type: 'error' });
      return;
    }

    // Preserve historical snapshot of issues at the moment of submission
    const referencedIssuesSnapshot = storeScopedIssues
      .filter(
        (iss) =>
          iss.source_run_id === runId ||
          (iss.linked_run_ids && iss.linked_run_ids.includes(runId))
      )
      .map((iss) => ({
        issue_id: iss.id,
        title: iss.title,
        status_at_submission: iss.status,
        blocking_at_submission: Boolean(iss.blocking),
        workaround_at_submission: iss.workaround || '',
        owner_at_submission: iss.owner_name || iss.assignee_name || '',
      }));

    const now = new Date().toISOString();
    const actorName = derivePersonName({ displayName: user.displayName, email: user.email });
    const updates = {
      status: 'submitted',
      submitted_at: now,
      submitted_by: user.uid,
      submitted_by_name: actorName,
      outcome: {
        code: evaluation.outcomeCode,
        label: evaluation.outcomeLabel,
        tone: evaluation.outcomeTone,
        reason: evaluation.outcomeReason,
        submitted_issues_snapshot: referencedIssuesSnapshot,
      },
    };

    try {
      if (isLocalMode) {
        setRuns((prev) => prev.map((r) => (r.id === runId ? { ...r, ...updates } : r)));
      } else {
        const runDoc = doc(db, 'artifacts', appId, 'stores', targetRun.store_id, 'runs', runId);
        await updateDoc(runDoc, updates);
      }
      showToast(`Submitted · ${evaluation.outcomeLabel} (open issues remain active)`);
    } catch (err) {
      console.error('Failed to submit run:', err);
      showToast('Could not submit checklist run.', {
        type: 'error',
        onRetry: () => handleSubmitChecklistRun(runId),
      });
    }
  };

  const handleReopenChecklistRun = async (runId: string, reason: string) => {
    if (!user || !runId || !reason.trim()) return;
    const isAuthorizedReopener = isLocalMode
      ? activeOpsRole === 'manager'
      : myStoreRole === 'owner' || myStoreRole === 'manager';
    if (!isAuthorizedReopener) {
      showToast('Only an authorized manager can reopen a submitted run.', { type: 'error' });
      return;
    }
    const targetRun = runs.find((r) => r.id === runId);
    if (!targetRun || targetRun.status !== 'submitted') return;

    const now = new Date().toISOString();
    const actorName = derivePersonName({ displayName: user.displayName, email: user.email });
    const historyEntry = {
      reopened_at: now,
      reopened_by_name: actorName,
      reopened_by_uid: user.uid,
      reason: reason.trim(),
      previous_submitted_at: targetRun.submitted_at ?? null,
      previous_submitted_by: targetRun.submitted_by ?? null,
      previous_submitted_by_name: targetRun.submitted_by_name ?? null,
      previous_outcome: targetRun.outcome ?? null,
    };

    const updates = {
      status: 'in_progress',
      reopen_history: [...(targetRun.reopen_history || []), historyEntry],
    };

    try {
      if (isLocalMode) {
        setRuns((prev) => prev.map((r) => (r.id === runId ? { ...r, ...updates } : r)));
      } else {
        const runDoc = doc(db, 'artifacts', appId, 'stores', targetRun.store_id, 'runs', runId);
        await updateDoc(runDoc, updates);
      }
      showToast('Checklist run reopened for edits');
    } catch (err) {
      console.error('Failed to reopen run:', err);
      showToast('Could not reopen checklist run.', { type: 'error' });
    }
  };

  // ==========================================================================
  // 4. DERIVED VIEW DATA
  // ==========================================================================
  const todayStr = getTodayLocalYYYYMMDD();

  const { todayTasks, overdueTasks } = useMemo(() => {
    const active = tasks.filter((t) => t.status !== 'completed');
    const dueToday = [];
    const overdue = [];

    active.forEach((t) => {
      if (t.due_date) {
        if (t.due_date === todayStr) dueToday.push(t);
        else if (t.due_date < todayStr) overdue.push(t);
      } else if (t.due_at) {
        const dt = new Date(t.due_at);
        const dtStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
        if (dtStr === todayStr) dueToday.push(t);
        else if (dtStr < todayStr) overdue.push(t);
      }
    });

    return { todayTasks: dueToday, overdueTasks: overdue };
  }, [tasks, todayStr]);

  const activeList = useMemo(
    () => lists.find((l) => l.id === selectedListId) || null,
    [lists, selectedListId]
  );

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) || null,
    [tasks, selectedTaskId]
  );

  const listMap = useMemo(() => {
    const map = {};
    lists.forEach((l) => {
      map[l.id] = l;
    });
    return map;
  }, [lists]);

  const reminderTasks = useMemo(
    () =>
      tasks
        .filter((t) => t.status !== 'completed' && t.remind_at)
        .sort((a, b) => (a.remind_at || '').localeCompare(b.remind_at || ''))
        .slice(0, 5),
    [tasks]
  );

  const activeStore = useMemo(
    () => stores.find((s) => s.id === selectedStoreId) || stores[0] || null,
    [stores, selectedStoreId]
  );

  const activeStoreTemplates = useMemo(
    () => (activeStore ? resolveStoreTemplates(activeStore.id, savedTemplatesByStore[activeStore.id] || []) : []),
    [activeStore, savedTemplatesByStore]
  );

  const activeRun = useMemo(
    () => runs.find((r) => r.id === activeRunId) || null,
    [runs, activeRunId]
  );
  // Production role for the selected store, read from the server-side membership record.
  // Demo role switching never grants production permissions.
  const myStoreRole = useMemo(() => {
    if (isLocalMode || !selectedStoreId) return null;
    const m = storeMemberships.find((mm) => mm.store_id === selectedStoreId);
    return m?.role || null;
  }, [storeMemberships, selectedStoreId, isLocalMode]);

  const effectiveOpsRole: 'manager' | 'team_member' = useMemo(() => {
    if (isLocalMode) return activeOpsRole;
    return myStoreRole === 'owner' || myStoreRole === 'manager' ? 'manager' : 'team_member';
  }, [isLocalMode, activeOpsRole, myStoreRole]);

  // Template editing (UI gate; firestore.rules is the source of truth).
  const canEditTemplates = isLocalMode
    ? activeOpsRole === 'manager'
    : myStoreRole === 'owner' || myStoreRole === 'manager';

  const myRoleLabel = useMemo(() => {
    if (isLocalMode) return activeOpsRole === 'manager' ? 'Manager' : 'Team member';
    if (myStoreRole === 'owner') return 'Owner';
    if (myStoreRole === 'manager') return 'Manager';
    return 'Team member';
  }, [isLocalMode, activeOpsRole, myStoreRole]);

  const currentUserDisplayName = useMemo(
    () => (user ? derivePersonName({ displayName: user.displayName, email: user.email }) : ''),
    [user?.displayName, user?.email]
  );

  const memberLookup = useMemo(() => {
    const map: Record<string, { display_name?: string; email?: string; role?: string }> = {};
    Object.values(storeDirectory).forEach((membersList) => {
      (membersList || []).forEach((m: any) => {
        if (m?.uid) {
          map[m.uid] = {
            display_name: m.display_name,
            email: m.email,
            role: m.role,
          };
        }
      });
    });
    if (user?.uid) {
      map[user.uid] = {
        ...(map[user.uid] || {}),
        display_name: currentUserDisplayName,
        email: user.email || map[user.uid]?.email,
      };
    }
    return map;
  }, [storeDirectory, user?.uid, user?.email, currentUserDisplayName]);

  const activeStoreMembers = useMemo(
    () => (activeStore?.id ? storeDirectory[activeStore.id] || [] : []),
    [storeDirectory, activeStore?.id]
  );

  // ==========================================================================
  // 5. RENDER
  // ==========================================================================
  // Auth gate: a configured backend with no signed-in session blocks the app.
  if (isFirebaseConfigured && authReady && !user) {
    return (
      <AuthGate
        auth={auth}
        authFatal={authFatal}
        onTryDemo={enterDemoMode}
      />
    );
  }

  // Release guard: a production build must not present itself as a working
  // cloud deployment when backend configuration is absent or malformed.
  // Demo mode remains fully available in development builds and when a
  // visitor explicitly opens the in-memory demo (/?demo=1).
  if (import.meta.env.PROD && isLocalMode && !demoMode) {
    return (
      <main className="min-h-screen bg-paper text-ink flex items-center justify-center px-6 font-sans antialiased">
        <div className="max-w-md w-full bg-white border border-line rounded-2xl p-8 shadow-sm">
          <AlertTriangle className="w-8 h-8 text-brand mb-4" />
          <h1 className="text-xl font-bold tracking-tight mb-2">Cloud configuration required</h1>
          <p className="text-sm text-ink-muted leading-relaxed mb-4">
            This production build of Loop was released without valid backend
            credentials, so sign-in and data persistence are unavailable.
            {firebaseConfigError ? ` (${firebaseConfigError})` : ''}
          </p>
          <p className="text-xs text-ink-muted leading-relaxed">
            To deploy Loop, configure the <code className="bg-sand px-1 rounded">VITE_FIREBASE_CONFIG</code> environment
            variable with valid Firebase web-app credentials and rebuild. See
            the project README for the required configuration keys.
          </p>
        </div>
      </main>
    );
  }


  return (
    <div className="min-h-screen bg-paper text-ink flex flex-col md:flex-row font-sans antialiased selection:bg-brand/20">
      {/* ==================================================================== */}
      {/* DESKTOP SIDEBAR NAVIGATION                                           */}
      <aside className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 bg-sand border-r border-line px-4 py-6 z-20">
        {/* Brand Header */}
        <div className="px-2 mb-7">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <LoopMark className="w-8 h-8 shrink-0" />
              <span className="text-lg font-bold tracking-tight text-ink whitespace-nowrap">Loop</span>
            </div>
            {user && (
              <button
                type="button"
                onClick={() => (demoMode ? exitDemoMode() : signOutUser(auth))}
                className="text-[11px] font-medium px-2 py-1 rounded-lg bg-white/60 hover:bg-white text-ink-muted hover:text-ink transition-colors shrink-0"
                title={demoMode ? 'Exit demo' : 'Sign out'}
              >
                {demoMode ? 'Exit demo' : 'Sign out'}
              </button>
            )}
          </div>
          {user && !user.isAnonymous && (
            <div className="flex items-center justify-between gap-2 mt-1.5">
              <span
                className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-white/70 text-ink-muted max-w-[200px] truncate"
                title={user.email || currentUserDisplayName}
              >
                {currentUserDisplayName}
              </span>
            </div>
          )}
        </div>

        {/* Primary Destinations */}
        <nav aria-label="Main navigation" className="space-y-1">
          <button
            onClick={() => {
              setActiveDestination('today');
              setSelectedListId(null);
            }}
            className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              activeDestination === 'today'
                ? 'bg-white text-ink shadow-xs'
                : 'text-ink-muted hover:bg-white/60 hover:text-ink'
            }`}
          >
            <span className="flex items-center gap-3">
              <Sun className={`w-4 h-4 ${activeDestination === 'today' ? 'text-brand' : ''}`} />
              Today
            </span>
            {todayTasks.length + overdueTasks.length > 0 && (
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-brand/12 text-brand">
                {todayTasks.length + overdueTasks.length}
              </span>
            )}
          </button>

          <button
            onClick={() => {
              setActiveDestination('lists');
              setSelectedListId(null);
            }}
            className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              activeDestination === 'lists'
                ? 'bg-white text-ink shadow-xs'
                : 'text-ink-muted hover:bg-white/60 hover:text-ink'
            }`}
          >
            <span className="flex items-center gap-3">
              <Layers className={`w-4 h-4 ${activeDestination === 'lists' ? 'text-brand' : ''}`} />
              My Lists
            </span>
            <span className="text-xs text-ink-subtle">{lists.length}</span>
          </button>

          <button
            onClick={() => {
              setActiveDestination('store-ops');
              setSelectedListId(null);
            }}
            className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              activeDestination === 'store-ops' || activeDestination === 'run-detail'
                ? 'bg-white text-ink shadow-xs'
                : 'text-ink-muted hover:bg-white/60 hover:text-ink'
            }`}
          >
            <span className="flex items-center gap-3">
              <Store
                className={`w-4 h-4 ${
                  activeDestination === 'store-ops' || activeDestination === 'run-detail'
                    ? 'text-brand'
                    : ''
                }`}
              />
              Store Ops
            </span>
            {runs.filter((r) => r.status === 'in_progress').length > 0 && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-cobalt/12 text-cobalt">
                {runs.filter((r) => r.status === 'in_progress').length} active
              </span>
            )}
          </button>

          <button
            onClick={() => {
              setActiveDestination('templates');
              setSelectedListId(null);
            }}
            className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              activeDestination === 'templates'
                ? 'bg-white text-ink shadow-xs'
                : 'text-ink-muted hover:bg-white/60 hover:text-ink'
            }`}
          >
            <span className="flex items-center gap-3">
              <Sparkles
                className={`w-4 h-4 ${activeDestination === 'templates' ? 'text-brand' : ''}`}
              />
              Templates
            </span>
            <span className="text-xs text-ink-subtle">{activeStoreTemplates.length}</span>
          </button>
        </nav>

        {/* Quick Pinned Lists Section */}
        <div className="mt-8 flex-1 overflow-y-auto">
          <div className="flex items-center justify-between px-3 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-ink-subtle">
              Lists
            </span>
            <button
              onClick={() => setIsCreateListOpen(true)}
              aria-label="Create new list"
              className="p-1 rounded-lg text-ink-muted hover:bg-white hover:text-ink transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          {lists.length === 0 ? (
            <p className="px-3 py-2 text-xs text-ink-subtle">No lists yet. Create one to start.</p>
          ) : (
            <div className="space-y-1">
              {lists.map((list) => {
                const colorObj = LIST_COLORS.find((c) => c.id === list.color) || LIST_COLORS[0];
                const IconComp = LIST_ICONS[list.icon] || Layers;
                const isSelected =
                  activeDestination === 'list-detail' && selectedListId === list.id;
                const activeCount = tasks.filter(
                  (t) => t.list_id === list.id && t.status !== 'completed'
                ).length;

                return (
                  <button
                    key={list.id}
                    onClick={() => {
                      setSelectedListId(list.id);
                      setActiveDestination('list-detail');
                      setShowCompletedTasks(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                      isSelected
                        ? 'bg-white text-ink font-medium shadow-xs'
                        : 'text-ink-2 hover:bg-white/60'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <span
                        className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${colorObj.bg} ${colorObj.text}`}
                      >
                        <IconComp className="w-3.5 h-3.5" />
                      </span>
                      <span className="truncate">{list.title}</span>
                    </span>
                    {activeCount > 0 && (
                      <span className="text-xs text-ink-subtle ml-2">{activeCount}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Persistence Indicator & Demo Loader */}
        <div className="pt-4 border-t border-line space-y-2">
          {lists.length === 0 && (
            <button
              onClick={handleLoadDemoData}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-medium bg-white border border-line text-ink-2 hover:border-line-hover transition-colors"
            >
              <Database className="w-3.5 h-3.5 text-brand" />
              Load sample lists
            </button>
          )}
          <div className="px-2 flex items-center gap-2 text-[11px] text-ink-subtle">
            <span
              className={`w-2 h-2 rounded-full ${
                isLocalMode ? 'bg-amber-500' : 'bg-emerald-600'
              }`}
            />
            <span>{demoMode ? 'Demo — nothing is saved' : isLocalMode ? 'Local Session Mode' : 'Cloud Synced'}</span>
          </div>
        </div>
      </aside>

      {/* ==================================================================== */}
      {/* MAIN CONTENT AREA                                                    */}
      {/* ==================================================================== */}
      <main className="flex-1 min-w-0 md:pl-64 pb-24 md:pb-12">
        {/* Local Mode Notice Banner */}
        {demoMode && (
          <div className="sticky top-0 z-30 bg-ink text-white px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong className="text-brand-tint">Demo mode</strong> · Sample store with a real closing → handoff →
              opening story. Click anything — changes vanish when you leave.
            </span>
            <span className="flex items-center gap-2">
              <button
                type="button"
                onClick={exitDemoMode}
                className="px-3 py-1 rounded-lg bg-brand hover:bg-brand-hover-2 font-medium"
              >
                Use Loop for my store
              </button>
              {/* The sidebar's Exit demo is hidden below md (768px); mirror it here. */}
              <button
                type="button"
                onClick={exitDemoMode}
                className="md:hidden px-3 py-1 rounded-lg border border-white/30 hover:bg-white/10 font-medium"
              >
                Exit demo
              </button>
            </span>
          </div>
        )}
        {isLocalMode && !demoMode && (
          <div className="bg-amber-50 border-b border-amber-200/80 px-4 py-2 text-xs text-amber-900 flex items-center justify-between gap-2">
            <span>
              <strong>Local Demo Mode:</strong>{' '}
              {firebaseConfigError
                ? firebaseConfigError
                : 'Backend credentials are not configured in this environment.'}{' '}
              Changes are kept in memory for this session.
            </span>
          </div>
        )}

        {/* Sync Error Banner */}
        {syncError && (
          <div className="bg-red-50 border-b border-red-200 px-4 py-3 text-sm text-red-800 flex items-center justify-between">
            <span className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {syncError}
            </span>
          </div>
        )}

        <div className="max-w-3xl mx-auto px-4 sm:px-8 pt-6 sm:pt-10">
          {loadingData ? (
            <div className="space-y-4 animate-pulse">
              <div className="h-8 w-40 bg-surface-sunken rounded-xl" />
              <div className="h-4 w-64 bg-surface-sunken rounded-lg" />
              <div className="h-24 bg-white rounded-2xl border border-line" />
              <div className="h-24 bg-white rounded-2xl border border-line" />
            </div>
          ) : (
            <>
              {activeDestination === 'today' && (
                <TodayView
                  todayTasks={todayTasks}
                  overdueTasks={overdueTasks}
                  reminderTasks={reminderTasks}
                  lists={lists}
                  listMap={listMap}
                  onToggleTask={handleToggleTaskStatus}
                  onOpenTask={(t) => setSelectedTaskId(t.id)}
                  onDeleteTask={handleDeleteTask}
                  onAddTasks={handleAddTasks}
                  onOpenCreateList={() => setIsCreateListOpen(true)}
                  onLoadDemoData={handleLoadDemoData}
                  onNavigateList={(listId) => {
                    setSelectedListId(listId);
                    setActiveDestination('list-detail');
                  }}
                />
              )}

              {activeDestination === 'lists' && (
                <MyListsView
                  lists={lists}
                  tasks={tasks}
                  onSelectList={(listId) => {
                    setSelectedListId(listId);
                    setActiveDestination('list-detail');
                    setShowCompletedTasks(false);
                  }}
                  onOpenCreateList={() => setIsCreateListOpen(true)}
                  onLoadDemoData={handleLoadDemoData}
                />
              )}

              {activeDestination === 'list-detail' && activeList && (
                <ListDetailView
                  list={activeList}
                  tasks={tasks.filter((t) => t.list_id === activeList.id)}
                  showCompleted={showCompletedTasks}
                  onToggleShowCompleted={() => setShowCompletedTasks((v) => !v)}
                  isCelebrating={celebratingListId === activeList.id}
                  onBack={() => {
                    setSelectedListId(null);
                    setActiveDestination('lists');
                  }}
                  onUpdateList={(updates) => handleUpdateList(activeList.id, updates)}
                  onDeleteList={() => handleDeleteList(activeList.id)}
                  onAddTasks={(titles) => handleAddTasks(activeList.id, titles)}
                  onToggleTask={handleToggleTaskStatus}
                  onOpenTask={(t) => setSelectedTaskId(t.id)}
                  onDeleteTask={handleDeleteTask}
                  onOpenShare={() => setShareModalListId(activeList.id)}
                  onToast={showToast}
                />
              )}

              {activeDestination === 'list-detail' && !activeList && (
                <div className="bg-white rounded-2xl border border-line p-8 text-center">
                  <p className="text-ink-muted mb-4">This list could not be found.</p>
                  <button
                    onClick={() => setActiveDestination('lists')}
                    className="px-4 py-2 rounded-xl bg-brand text-white text-sm font-medium"
                  >
                    Back to My Lists
                  </button>
                </div>
              )}

              {activeDestination === 'templates' && (
                <TemplatesPlaceholderView
                  storeTemplates={activeStoreTemplates}
                  activeStore={activeStore}
                  stores={stores}
                  onSelectStore={setSelectedStoreId}
                  canEditTemplates={canEditTemplates && Boolean(activeStore)}
                  onEditTemplate={(tpl) => setTemplateEditorState({ template: tpl, mode: 'edit' })}
                  onDuplicateTemplate={(tpl) => activeStore && handleDuplicateTemplate(activeStore.id, tpl)}
                  onNewCustomTemplate={() => activeStore && handleNewCustomTemplate(activeStore.id)}
                  onDeleteTemplate={(tpl) => activeStore && handleDeleteCustomTemplate(activeStore.id, tpl)}
                  onStartRun={(type) => {
                    if (stores.length === 0) {
                      setActiveDestination('store-ops');
                      showToast('Add or load a store first to start an operational checklist.');
                    } else {
                      setStartRunModalType(type);
                    }
                  }}
                  onOpenCreateList={() => setIsCreateListOpen(true)}
                  onLoadDemoData={handleLoadDemoData}
                  hasLists={lists.length > 0}
                  onUseTemplate={handleUsePersonalTemplate}
                />
              )}

              {activeDestination === 'store-ops' && (
                <StoreOpsHomeView
                  stores={stores}
                  activeStore={activeStore}
                  onSelectStore={setSelectedStoreId}
                  runs={runs}
                  issues={issues}
                  activeRole={effectiveOpsRole}
                  onChangeRole={setActiveOpsRole}
                  onStartRun={(templateId) => setStartRunModalType(templateId)}
                  customTemplates={activeStoreTemplates.filter((t) => templateKind(t) === 'custom')}
                  onOpenRun={(runId) => {
                    setActiveRunId(runId);
                    setActiveDestination('run-detail');
                  }}
                  onLoadStoreDemo={handleLoadStoreDemo}
                  onCreateStore={handleCreateStore}
                  isDemo={isLocalMode}
                  myRoleLabel={myRoleLabel}
                  canInvite={!isLocalMode && (myStoreRole === 'owner' || myStoreRole === 'manager')}
                  canCreateStore={isLocalMode || myStoreRole === 'owner' || stores.length === 0}
                  currentUserUid={user ? user.uid : ''}
                  currentUserName={currentUserDisplayName}
                  storeMembers={activeStoreMembers}
                  memberLookup={memberLookup}
                  onCreateInvite={handleCreateInvite}
                  invitePanelCode={invitePanelCode}
                  onClearInvitePanel={() => setInvitePanelCode(null)}
                  onJoinStore={handleRedeemInvite}
                  onAcknowledgeIssue={handleAcknowledgeIssue}
                  onAssignIssue={handleAssignIssue}
                  onAddIssueUpdate={handleAddIssueUpdate}
                  onResolveIssue={handleResolveIssue}
                  onReopenIssue={handleReopenIssue}
                  onCreateManualIssue={handleCreateManualStoreIssue}
                />
              )}

              {activeDestination === 'run-detail' && activeRun && (
                <ChecklistRunDetailView
                  run={activeRun}
                  allStoreRuns={runs.filter((r) => r.store_id === activeRun.store_id)}
                  storeIssues={issues.filter((i) => i.store_id === activeRun.store_id)}
                  activeRole={effectiveOpsRole}
                  onChangeRole={setActiveOpsRole}
                  isDemo={isLocalMode}
                  currentUserUid={user ? user.uid : ''}
                  currentUserName={currentUserDisplayName}
                  memberLookup={memberLookup}
                  onBack={() => {
                    setActiveRunId(null);
                    setActiveDestination('store-ops');
                  }}
                  onOpenRun={(targetRunId) => setActiveRunId(targetRunId)}
                  onUpdateResponse={(itemId, patch) =>
                    handleUpdateRunResponse(activeRun.id, itemId, patch)
                  }
                  onAcknowledgeIssue={handleAcknowledgeIssue}
                  onAssignIssue={handleAssignIssue}
                  onAddIssueUpdate={handleAddIssueUpdate}
                  onResolveIssue={handleResolveIssue}
                  onReopenIssue={handleReopenIssue}
                  onSubmitRun={() => handleSubmitChecklistRun(activeRun.id)}
                  onReopenRun={(reason) => handleReopenChecklistRun(activeRun.id, reason)}
                />
              )}

              {activeDestination === 'run-detail' && !activeRun && (
                <div className="bg-white rounded-2xl border border-line p-8 text-center">
                  <p className="text-ink-muted mb-4">
                    {startedRun && startedRun.id === activeRunId
                      ? 'Opening checklist…'
                      : 'This checklist run could not be found.'}
                  </p>
                  <button
                    onClick={() => setActiveDestination('store-ops')}
                    className="px-4 py-2 rounded-xl bg-brand text-white text-sm font-medium"
                  >
                    Back to Store Ops
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </main>

      {/* ==================================================================== */}
      {/* MOBILE BOTTOM NAVIGATION                                             */}
      {/* ==================================================================== */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-xs border-t border-line px-1 py-1.5 flex items-center justify-around z-30"
      >
        <button
          onClick={() => {
            setActiveDestination('today');
            setSelectedListId(null);
          }}
          className={`flex flex-col items-center justify-center py-1.5 px-2.5 rounded-xl text-[11px] font-medium ${
            activeDestination === 'today' ? 'text-brand' : 'text-ink-muted'
          }`}
        >
          <Sun className="w-5 h-5 mb-0.5" />
          <span>Today</span>
        </button>

        <button
          onClick={() => {
            setActiveDestination('lists');
            setSelectedListId(null);
          }}
          className={`flex flex-col items-center justify-center py-1.5 px-2.5 rounded-xl text-[11px] font-medium ${
            activeDestination === 'lists' || activeDestination === 'list-detail'
              ? 'text-brand'
              : 'text-ink-muted'
          }`}
        >
          <Layers className="w-5 h-5 mb-0.5" />
          <span>Lists</span>
        </button>

        <button
          onClick={() => setIsCreateListOpen(true)}
          aria-label="New List"
          className="flex items-center justify-center w-10 h-10 rounded-2xl bg-brand text-white shadow-sm active:scale-95 transition-transform"
        >
          <Plus className="w-5 h-5" />
        </button>

        <button
          onClick={() => {
            setActiveDestination('store-ops');
            setSelectedListId(null);
          }}
          className={`flex flex-col items-center justify-center py-1.5 px-2.5 rounded-xl text-[11px] font-medium ${
            activeDestination === 'store-ops' || activeDestination === 'run-detail'
              ? 'text-brand'
              : 'text-ink-muted'
          }`}
        >
          <Store className="w-5 h-5 mb-0.5" />
          <span>Store Ops</span>
        </button>

        <button
          onClick={() => {
            setActiveDestination('templates');
            setSelectedListId(null);
          }}
          className={`flex flex-col items-center justify-center py-1.5 px-2.5 rounded-xl text-[11px] font-medium ${
            activeDestination === 'templates' ? 'text-brand' : 'text-ink-muted'
          }`}
        >
          <Sparkles className="w-5 h-5 mb-0.5" />
          <span>Templates</span>
        </button>
      </nav>

      {templateEditorState && activeStore && (
        <TemplateEditor
          key={templateEditorState.template.id}
          template={templateEditorState.template}
          mode={templateEditorState.mode}
          storeName={activeStore.name}
          onClose={() => setTemplateEditorState(null)}
          onSave={(draft) => handleSaveTemplate(activeStore.id, draft)}
        />
      )}

      {/* ==================================================================== */}
      {/* START / RESUME STORE RUN MODAL                                       */}
      {/* ==================================================================== */}
      {startRunModalType && (
        <StartChecklistRunModal
          templateId={startRunModalType}
          getTemplates={getStoreTemplates}
          stores={stores}
          initialStoreId={activeStore?.id || stores[0]?.id}
          existingRuns={runs}
          unresolvedIssues={issues.filter((i) => i.status !== 'resolved')}
          onClose={() => setStartRunModalType(null)}
          onUnavailable={(reason) => {
            setStartRunModalType(null);
            // A lost store already shows "You no longer have access to …".
            if (reason === 'template-gone') {
              showToast('This checklist was deleted. Nothing was started.', { type: 'error' });
            }
          }}
          onStart={handleStartChecklistRun}
          onResume={(runId) => {
            setStartRunModalType(null);
            setActiveRunId(runId);
            setActiveDestination('run-detail');
          }}
        />
      )}

      {/* ==================================================================== */}
      {/* CREATE LIST MODAL                                                    */}
      {/* ==================================================================== */}
      {isCreateListOpen && (
        <CreateListModal
          onClose={() => setIsCreateListOpen(false)}
          onCreate={handleCreateList}
        />
      )}

      {shareModalListId &&
        (() => {
            const shareList = lists.find((l) => l.id === shareModalListId);
            if (!shareList) return null;
            return (
              <ShareListModal
                list={shareList}
                currentUserUid={user ? user.uid : ''}
                currentUserName={currentUserDisplayName}
                memberLookup={memberLookup}
                isLocalMode={isLocalMode}
                onClose={() => setShareModalListId(null)}
                onAddMember={(uid) => handleAddShareMember(shareModalListId, uid)}
                onRemoveMember={(uid) => handleRemoveShareMember(shareModalListId, uid)}
              />
            );
        })()}

      {/* ==================================================================== */}
      {/* TASK DETAIL SLIDE-OVER PANEL                                         */}
      {/* ==================================================================== */}
      {selectedTask && (
        <TaskDetailDrawer
          task={selectedTask}
          list={listMap[selectedTask.list_id]}
          userUid={user ? user.uid : ''}
          currentUserName={currentUserDisplayName}
          memberLookup={memberLookup}
          onClose={() => setSelectedTaskId(null)}
          onUpdate={(updates) => handleUpdateTask(selectedTask.id, updates)}
          onToggleComplete={() => handleToggleTaskStatus(selectedTask)}
          onDelete={() => handleDeleteTask(selectedTask)}
        />
      )}

      {/* ==================================================================== */}
      {/* TOAST FEEDBACK & UNDO BAR                                            */}
      {/* ==================================================================== */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 md:bottom-6 right-4 left-4 md:left-auto md:min-w-[320px] max-w-md z-50 bg-ink text-white px-4 py-3 rounded-2xl shadow-lg flex items-center justify-between gap-3"
        >
          <span className="text-sm font-medium leading-snug">{toast.message}</span>
          <div className="flex items-center gap-2 shrink-0">
            {toast.onUndo && (
              <button
                onClick={() => {
                  const fn = toast.onUndo;
                  setToast(null);
                  fn();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-semibold text-white transition-colors"
              >
                <Undo2 className="w-3.5 h-3.5" />
                Undo
              </button>
            )}
            {toast.onRetry && (
              <button
                onClick={() => {
                  const fn = toast.onRetry;
                  setToast(null);
                  fn();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-brand hover:bg-brand-hover text-xs font-semibold text-white transition-colors"
              >
                Retry
              </button>
            )}
            <button
              onClick={() => setToast(null)}
              aria-label="Dismiss notification"
              className="p-1 text-white/60 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// VIEW 4: TEMPLATES DESTINATION (Store Operations + Personal Roadmap)
// ============================================================================
function TemplatesPlaceholderView({
  storeTemplates = [],
  activeStore,
  stores = [],
  onSelectStore,
  canEditTemplates = false,
  onEditTemplate,
  onDuplicateTemplate,
  onNewCustomTemplate,
  onDeleteTemplate,
  onStartRun,
  onOpenCreateList,
  onLoadDemoData,
  hasLists,
  onUseTemplate,
}: {
  storeTemplates?: StoreTemplate[];
  activeStore?: any;
  stores?: any[];
  onSelectStore?: (id: string) => void;
  canEditTemplates?: boolean;
  onEditTemplate?: (tpl: StoreTemplate) => void;
  onDuplicateTemplate?: (tpl: StoreTemplate) => void;
  onNewCustomTemplate?: () => void;
  onDeleteTemplate?: (tpl: StoreTemplate) => void;
  onStartRun: (templateId: string) => void;
  onOpenCreateList: () => void;
  onLoadDemoData: () => void;
  hasLists: boolean;
  onUseTemplate: (tpl: any) => void;
}) {
  const [previewTpl, setPreviewTpl] = useState<StoreTemplate | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  return (
    <div className="space-y-8 min-w-0">
      <header>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">Templates</h1>
        <p className="text-sm text-ink-muted mt-1">
          Store checklists for each location, plus personal routines.
        </p>
      </header>

      <section className="space-y-3 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex flex-wrap items-center gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
              Store checklists
            </h2>
            {stores.length > 1 && onSelectStore ? (
              <select
                aria-label="Templates for store"
                value={activeStore?.id || ''}
                onChange={(e) => onSelectStore(e.target.value)}
                className="max-w-full min-w-0 truncate rounded-lg bg-white border border-line px-2 py-1 text-xs font-semibold text-ink"
              >
                {stores.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))}
              </select>
            ) : activeStore ? (
              <span className="text-xs font-semibold text-ink truncate">· {activeStore.name}</span>
            ) : null}
          </div>
          {canEditTemplates && activeStore && onNewCustomTemplate && (
            <button
              onClick={onNewCustomTemplate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-ink hover:bg-ink-hover text-white text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" /> Add custom checklist
            </button>
          )}
        </div>
        {!canEditTemplates && activeStore && (
          <p className="text-[11px] text-ink-subtle">
            Owners and managers can edit checklists. You can preview and start them.
          </p>
        )}
        {!activeStore && (
          <p className="text-xs text-ink-subtle">Add or join a store to see its checklists.</p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {storeTemplates.map((tpl) => {
            const kind = templateKind(tpl);
            const totalItems = countTemplateItems(tpl);
            const blockingCount = countBlockingItems(tpl);
            return (
              <div
                key={tpl.id}
                data-testid={`template-card-${tpl.id}`}
                className="bg-white rounded-2xl border border-line p-5 flex flex-col justify-between gap-4 shadow-2xs min-w-0"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-cobalt">
                      {kind === 'opening' ? 'Opening check-in' : kind === 'closing' ? 'Closing wrap-up' : 'Custom checklist'}
                    </span>
                    <span className="text-[11px] text-ink-subtle">v{tpl.version}</span>
                  </div>
                  <h3 className="text-base font-bold text-ink break-words">{tpl.title}</h3>
                  {tpl.description && (
                    <p className="text-xs text-ink-muted leading-relaxed">{tpl.description}</p>
                  )}
                  <p className="text-[11px] text-ink-subtle pt-1">
                    {tpl.sections.length} sections · {totalItems} checks · {blockingCount} blocking
                    {tpl.updated_by_name && !tpl.is_starter ? ` · edited by ${tpl.updated_by_name}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    onClick={() => setPreviewTpl(tpl)}
                    className="px-3 py-2 rounded-xl bg-sand hover:bg-surface-hover text-xs font-semibold text-ink transition-colors"
                  >
                    Preview
                  </button>
                  {canEditTemplates && onEditTemplate && (
                    <button
                      onClick={() => onEditTemplate(tpl)}
                      className="px-3 py-2 rounded-xl bg-sand hover:bg-surface-hover text-xs font-semibold text-ink transition-colors"
                    >
                      Edit
                    </button>
                  )}
                  {canEditTemplates && onDuplicateTemplate && (
                    <button
                      onClick={() => onDuplicateTemplate(tpl)}
                      className="px-3 py-2 rounded-xl bg-sand hover:bg-surface-hover text-xs font-semibold text-ink transition-colors"
                    >
                      Duplicate
                    </button>
                  )}
                  {canEditTemplates && kind === 'custom' && onDeleteTemplate && (
                    confirmDeleteId === tpl.id ? (
                      <button
                        onClick={() => {
                          setConfirmDeleteId(null);
                          onDeleteTemplate(tpl);
                        }}
                        className="px-3 py-2 rounded-xl bg-red-50 text-danger text-xs font-semibold"
                      >
                        Confirm delete
                      </button>
                    ) : (
                      <button
                        onClick={() => setConfirmDeleteId(tpl.id)}
                        className="px-3 py-2 rounded-xl text-danger hover:bg-red-50 text-xs font-semibold"
                      >
                        Delete
                      </button>
                    )
                  )}
                  <button
                    onClick={() => onStartRun(tpl.id)}
                    className="flex-1 min-w-[8rem] px-3.5 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-semibold transition-colors"
                  >
                    {templateStartLabel(tpl)}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Personal Life Templates (Phase 3: active) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
            Personal Life & Projects
          </h2>
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-sand text-ink-muted">
            Creates a real list
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {STARTER_PERSONAL_TEMPLATES.map((tpl) => (
            <div
              key={tpl.id}
              className="bg-white rounded-2xl border border-line p-4 flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-subtle">
                  {tpl.category}
                </span>
                <h3 className="text-sm font-semibold text-ink mt-0.5">{tpl.title}</h3>
                <p className="text-xs text-ink-subtle mt-0.5">{tpl.tasks.length} starter tasks</p>
              </div>
              <button
                onClick={() => onUseTemplate(tpl)}
                className="shrink-0 px-3 py-1.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-semibold transition-colors"
              >
                Use template
              </button>
            </div>
          ))}
        </div>
      </section>

      <div className="bg-white rounded-2xl border border-line p-5 flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm text-ink-muted">
          Need a personal checklist right away? Create a custom list or load sample data.
        </p>
        <div className="flex items-center gap-2.5">
          {!hasLists && (
            <button
              onClick={onLoadDemoData}
              className="px-3.5 py-2 rounded-xl bg-sand hover:bg-surface-hover text-xs font-semibold text-ink"
            >
              Load sample lists
            </button>
          )}
          <button
            onClick={onOpenCreateList}
            className="px-3.5 py-2 rounded-xl bg-ink hover:bg-ink-hover text-xs font-semibold text-white"
          >
            Create personal list
          </button>
        </div>
      </div>

      {/* Operational Template Preview Modal */}
      {previewTpl && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setPreviewTpl(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white w-full max-w-lg max-h-[85vh] rounded-3xl border border-line shadow-xl flex flex-col overflow-hidden"
          >
            <div className="p-5 border-b border-line flex items-center justify-between">
              <div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-cobalt">
                  Template Preview · v{previewTpl.version}
                </span>
                <h3 className="text-lg font-bold text-ink">{previewTpl.title}</h3>
              </div>
              <button
                onClick={() => setPreviewTpl(null)}
                aria-label="Close preview"
                className="p-1.5 rounded-xl text-ink-subtle hover:bg-sand"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              {previewTpl.sections.map((sec) => (
                <div key={sec.id} className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-ink-muted">
                    {sec.title}
                  </h4>
                  <div className="bg-paper rounded-xl border border-line divide-y divide-surface-sunken">
                    {sec.items.map((item) => (
                      <div key={item.id} className="p-3 space-y-1">
                        <p className="text-xs font-medium text-ink">{item.title}</p>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-medium">
                          <span className="px-1.5 py-0.5 rounded bg-white border border-line text-ink-muted">
                            {item.response_type === 'yes_no'
                              ? 'Yes / No'
                              : item.response_type === 'number'
                              ? 'Number'
                              : item.response_type === 'text'
                              ? 'Short note'
                              : 'Checkbox'}
                          </span>
                          {item.required && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200/80">
                              Required
                            </span>
                          )}
                          {item.blocking && (
                            <span className="px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200/80">
                              Blocking
                            </span>
                          )}
                          {item.allow_na && (
                            <span className="px-1.5 py-0.5 rounded bg-sand text-ink-muted">
                              N/A allowed
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <div className="p-4 border-t border-line bg-paper flex items-center justify-end gap-2">
              <button
                onClick={() => setPreviewTpl(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-ink-muted hover:bg-line"
              >
                Close
              </button>
              <button
                onClick={() => {
                  const id = previewTpl.id;
                  setPreviewTpl(null);
                  onStartRun(id);
                }}
                className="px-4 py-2 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover"
              >
                {templateStartLabel(previewTpl)}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// VIEW 5: STORE OPERATIONS HOME SCREEN
// ============================================================================
function StoreOpsHomeView({
  stores,
  activeStore,
  onSelectStore,
  runs,
  issues,
  activeRole,
  onChangeRole,
  onStartRun,
  onOpenRun,
  onLoadStoreDemo,
  onCreateStore,
  isDemo,
  myRoleLabel,
  canInvite,
  canCreateStore = true,
  currentUserUid = '',
  currentUserName = '',
  storeMembers = [],
  memberLookup = {},
  onCreateInvite,
  invitePanelCode,
  onClearInvitePanel,
  onJoinStore,
  onAcknowledgeIssue,
  onAssignIssue,
  onAddIssueUpdate,
  onResolveIssue,
  onReopenIssue,
  onCreateManualIssue,
  customTemplates = [],
}: any) {
  const [showAddStore, setShowAddStore] = useState(false);
  const [newStoreName, setNewStoreName] = useState('');
  const [newStoreCode, setNewStoreCode] = useState('');
  const [newStoreTz, setNewStoreTz] = useState('America/New_York');
  const [showNewIssueForm, setShowNewIssueForm] = useState(false);
  const [manualIssueTitle, setManualIssueTitle] = useState('');
  const [manualIssueDetails, setManualIssueDetails] = useState('');
  const [manualIssueWorkaround, setManualIssueWorkaround] = useState('');
  const [manualIssueOwner, setManualIssueOwner] = useState('');
  const [manualIssueBlocking, setManualIssueBlocking] = useState(false);
  const [manualIssueHandoff, setManualIssueHandoff] = useState(true);
  const [showResolvedIssues, setShowResolvedIssues] = useState(false);
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joinError, setJoinError] = useState(null);

  const handleJoinSubmit = async (e) => {
    e.preventDefault();
    setJoinError(null);
    const result = await onJoinStore(joinCodeInput);
    if (result && !result.ok) {
      setJoinError(result.error || 'Could not join with that code.');
    } else {
      setJoinCodeInput('');
    }
  };

  const storeOpDate = activeStore
    ? getOperationalDateInTimezone(activeStore.timezone)
    : getTodayLocalYYYYMMDD();

  const storeRuns = useMemo(() => {
    if (!activeStore) return [];
    return runs.filter((r) => r.store_id === activeStore.id);
  }, [runs, activeStore]);

  const openStoreIssues = useMemo(() => {
    if (!activeStore) return [];
    return issues.filter((i) => i.store_id === activeStore.id && i.status !== 'resolved');
  }, [issues, activeStore]);

  const resolvedStoreIssues = useMemo(() => {
    if (!activeStore) return [];
    return issues.filter((i) => i.store_id === activeStore.id && i.status === 'resolved');
  }, [issues, activeStore]);

  const todayOpeningRun = storeRuns.find(
    (r) => r.type === 'opening' && r.operational_date === storeOpDate
  );
  const todayClosingRun = storeRuns.find(
    (r) => r.type === 'closing' && r.operational_date === storeOpDate
  );

  const handleAddStoreSubmit = (e) => {
    e.preventDefault();
    if (!newStoreName.trim()) return;
    onCreateStore({ name: newStoreName, code: newStoreCode, timezone: newStoreTz });
    setNewStoreName('');
    setNewStoreCode('');
    setShowAddStore(false);
  };

  return (
    <div className="space-y-6">
      {/* Header & Role Simulation Switcher */}
      <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">
              Store Operations
            </h1>
          </div>
          <p className="text-sm text-ink-muted mt-1">
            Structured opening check-ins, closing wrap-ups, and shift readiness.
          </p>
        </div>

        {/* DEMO-ONLY role switcher: grants nothing in production. Real role comes
            from the server-side membership record (read-only display in cloud mode). */}
        {isDemo && (
        <div className="inline-flex items-center gap-1.5 bg-sand p-1 rounded-xl border border-line self-start">
          <span className="text-[11px] font-medium text-ink-subtle pl-2 pr-1">Demo Role:</span>
          <button
            type="button"
            onClick={() => onChangeRole('manager')}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
              activeRole === 'manager'
                ? 'bg-white text-ink shadow-2xs'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            Manager
          </button>
          <button
            type="button"
            onClick={() => onChangeRole('team_member')}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
              activeRole === 'team_member'
                ? 'bg-white text-ink shadow-2xs'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            Team Member
          </button>
        </div>
        )}
        {!isDemo && (
          <div className="inline-flex items-center gap-1.5 bg-sand px-3 py-1.5 rounded-xl border border-line self-start">
            <span className="text-[11px] font-medium text-ink-subtle">Your role:</span>
            <span className="text-[11px] font-semibold text-ink capitalize">{myRoleLabel}</span>
          </div>
        )}
      </header>

      {/* Invite teammate (production, owner/manager only) */}
      {canInvite && (
        <div className="bg-white rounded-2xl border border-line p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-ink">Team</p>
              <p className="text-xs text-ink-subtle">Generate a one-time invite code. It expires in 7 days.</p>
            </div>
            <div className="flex items-center gap-2">
              {invitePanelCode && (
                <code
                  className="text-xs font-mono bg-sand border border-line rounded-lg px-2.5 py-1.5 text-ink break-all max-w-[220px]"
                  title="One-time invite code"
                >
                  {invitePanelCode}
                </code>
              )}
              <button
                type="button"
                onClick={() => (invitePanelCode ? onClearInvitePanel() : onCreateInvite('team'))}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cobalt hover:bg-cobalt-hover text-white text-xs font-medium transition-colors"
              >
                <Users className="w-3.5 h-3.5" />
                {invitePanelCode ? 'Hide code' : 'Invite teammate'}
              </button>
            </div>
          </div>
          {storeMembers.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-line-faint">
              {storeMembers.map((m: any) => (
                <span
                  key={m.uid}
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-full bg-paper border border-line text-ink"
                >
                  <span>{formatMemberLabel(m.uid, memberLookup, currentUserUid, currentUserName)}</span>
                  <span className="text-[10px] text-ink-subtle capitalize">
                    {m.role === 'team' ? 'Team member' : m.role}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Join a store with an invite code (production only) */}
      {!isDemo && (
        <form
          onSubmit={handleJoinSubmit}
          className="bg-sand rounded-2xl border border-line p-4 flex flex-wrap items-center gap-2"
        >
          <label htmlFor="join-code" className="text-xs font-medium text-ink-muted">
            Have an invite code?
          </label>
          <input
            id="join-code"
            type="text"
            value={joinCodeInput}
            onChange={(e) => setJoinCodeInput(e.target.value)}
            placeholder="Paste invite code"
            className="flex-1 min-w-[200px] rounded-lg border border-line-strong px-3 py-1.5 text-sm bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          />
          <button
            type="submit"
            className="px-3 py-1.5 rounded-lg bg-white border border-line-strong hover:bg-white/70 text-xs font-medium text-ink transition-colors"
          >
            Join store
          </button>
          {joinError && (
            <p role="alert" className="w-full text-xs text-red-700">{joinError}</p>
          )}
        </form>
      )}

      {/* Empty Store Onboarding State */}
      {stores.length === 0 ? (
        <div className="bg-white rounded-2xl border border-line p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-cobalt/10 text-cobalt flex items-center justify-center mx-auto">
            <Building2 className="w-6 h-6" />
          </div>
          <div className="max-w-md mx-auto space-y-1.5">
            <h2 className="text-base font-semibold text-ink">Set up a store location</h2>
            <p className="text-sm text-ink-muted">
              Store operations are separate from your personal lists. Load the isolated demo store
              workspace or create a store to start an opening or closing run.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              onClick={onLoadStoreDemo}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-sm font-medium transition-colors"
            >
              <Database className="w-4 h-4" />
              Load demo store workspace
            </button>
            <button
              onClick={() => setShowAddStore(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sand hover:bg-surface-hover text-ink text-sm font-medium transition-colors"
            >
              <Plus className="w-4 h-4" />
              Add store location
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Store Selector & Operational Date Bar */}
          <div className="bg-white rounded-2xl border border-line p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 shadow-2xs">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="w-10 h-10 rounded-xl bg-cobalt/10 text-cobalt flex items-center justify-center shrink-0">
                <Store className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  {stores.length > 1 ? (
                    <select
                      aria-label="Select active store"
                      value={activeStore?.id || ''}
                      onChange={(e) => onSelectStore(e.target.value)}
                      className="max-w-full min-w-0 truncate text-base font-bold text-ink bg-paper px-2.5 py-1 rounded-lg border border-line focus:border-brand focus:outline-none"
                    >
                      {stores.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.code})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <h2 className="text-base font-bold text-ink truncate">{activeStore?.name}</h2>
                  )}
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-sand text-ink-muted shrink-0">
                    {activeStore?.timezone}
                  </span>
                </div>
                <p className="text-xs text-ink-muted mt-0.5">
                  Operational Date: <strong>{formatOperationalDateDisplay(storeOpDate)}</strong> (
                  {storeOpDate})
                </p>
              </div>
            </div>

            {canCreateStore && (
              <button
                type="button"
                onClick={() => setShowAddStore((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sand hover:bg-surface-hover text-xs font-semibold text-ink self-start sm:self-auto"
              >
                <Plus className="w-3.5 h-3.5" />
                Add location
              </button>
            )}
          </div>

          {/* Primary Action Cards: Today's Opening & Closing */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* OPENING CARD */}
            <OperationalStatusCard
              title="Store Opening"
              subtitle="Arrival walkthrough, equipment check, and readiness sign-off"
              type="opening"
              run={todayOpeningRun}
              storeIssues={openStoreIssues}
              handoffCount={openStoreIssues.filter((i) => i.flagged_for_next_opening).length}
              onStart={() => onStartRun('opening')}
              onOpenRun={onOpenRun}
            />

            {/* CLOSING CARD */}
            <OperationalStatusCard
              title="Store Closing"
              subtitle="Floor reset, POS end-of-day close, and next-shift handoff"
              type="closing"
              run={todayClosingRun}
              storeIssues={openStoreIssues}
              handoffCount={0}
              onStart={() => onStartRun('closing')}
              onOpenRun={onOpenRun}
            />
          </div>

          {/* Custom checklists (e.g. a mid-day check) */}
          {customTemplates.length > 0 && (
            <div className="bg-white rounded-2xl border border-line divide-y divide-surface-sunken">
              <h3 className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                Other checklists
              </h3>
              {customTemplates.map((tpl: StoreTemplate) => (
                <div key={tpl.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 min-w-0">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-ink break-words">{tpl.title}</p>
                    <p className="text-[11px] text-ink-subtle">
                      v{tpl.version} · {countTemplateItems(tpl)} checks
                    </p>
                  </div>
                  <button
                    onClick={() => onStartRun(tpl.id)}
                    className="shrink-0 px-3.5 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-semibold"
                  >
                    {templateStartLabel(tpl)}
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Manager / Shift Attention Summary Bar */}
          {openStoreIssues.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <div className="bg-white rounded-xl border border-line px-3.5 py-2.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-red-700">
                  Blocking Opening
                </span>
                <p className="text-lg font-bold text-ink mt-0.5">
                  {openStoreIssues.filter((i) => i.blocking).length}
                </p>
              </div>
              <div className="bg-white rounded-xl border border-line px-3.5 py-2.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-800">
                  Awaiting Ack
                </span>
                <p className="text-lg font-bold text-ink mt-0.5">
                  {openStoreIssues.filter((i) => !i.acknowledged_by).length}
                </p>
              </div>
              <div className="bg-white rounded-xl border border-line px-3.5 py-2.5 col-span-2 sm:col-span-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  Unowned Issues
                </span>
                <p className="text-lg font-bold text-ink mt-0.5">
                  {openStoreIssues.filter((i) => !(i.owner_name || i.assignee_name)).length}
                </p>
              </div>
            </div>
          )}

          {/* Open Issues & Cross-Shift Handoff Notes */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                  From Previous Shift & Open Issues ({openStoreIssues.length})
                </h2>
                {openStoreIssues.some((i) => !i.acknowledged_by) && (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900">
                    {openStoreIssues.filter((i) => !i.acknowledged_by).length} awaiting acknowledgment
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => setShowNewIssueForm((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"
              >
                <Plus className="w-3.5 h-3.5" />
                Report problem
              </button>
            </div>

            {showNewIssueForm && activeStore && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!manualIssueTitle.trim()) return;
                  onCreateManualIssue({
                    storeId: activeStore.id,
                    title: manualIssueTitle,
                    details: manualIssueDetails,
                    workaround: manualIssueWorkaround,
                    ownerName: manualIssueOwner,
                    blocking: manualIssueBlocking,
                    flaggedForOpening: manualIssueHandoff,
                  });
                  setManualIssueTitle('');
                  setManualIssueDetails('');
                  setManualIssueWorkaround('');
                  setManualIssueOwner('');
                  setManualIssueBlocking(false);
                  setManualIssueHandoff(true);
                  setShowNewIssueForm(false);
                }}
                className="bg-white rounded-2xl border border-line p-4 space-y-3 shadow-2xs"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    required
                    value={manualIssueTitle}
                    onChange={(e) => setManualIssueTitle(e.target.value)}
                    placeholder="Short issue title (e.g., Receipt printer disconnects)..."
                    className="w-full px-3 py-2 rounded-xl bg-paper border border-line text-xs font-medium text-ink focus:border-brand focus:outline-none"
                  />
                  <input
                    type="text"
                    value={manualIssueOwner}
                    onChange={(e) => setManualIssueOwner(e.target.value)}
                    placeholder="Follow-up owner (e.g., Alex Rivera)..."
                    className="w-full px-3 py-2 rounded-xl bg-paper border border-line text-xs text-ink focus:border-brand focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={manualIssueDetails}
                    onChange={(e) => setManualIssueDetails(e.target.value)}
                    placeholder="What happened? (optional details)"
                    className="w-full px-3 py-2 rounded-xl bg-paper border border-line text-xs text-ink focus:border-brand focus:outline-none"
                  />
                  <input
                    type="text"
                    value={manualIssueWorkaround}
                    onChange={(e) => setManualIssueWorkaround(e.target.value)}
                    placeholder="Temporary workaround (e.g., Use register 2)..."
                    className="w-full px-3 py-2 rounded-xl bg-paper border border-line text-xs text-ink focus:border-brand focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-4 text-xs text-ink-muted">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={manualIssueHandoff}
                        onChange={(e) => setManualIssueHandoff(e.target.checked)}
                        className="rounded border-line-strong text-brand"
                      />
                      <span>Carry into next opening</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={manualIssueBlocking}
                        onChange={(e) => setManualIssueBlocking(e.target.checked)}
                        className="rounded border-line-strong text-red-600"
                      />
                      <span>Blocks next opening</span>
                    </label>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowNewIssueForm(false)}
                      className="px-3 py-1.5 text-xs text-ink-muted"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-3.5 py-1.5 rounded-xl bg-ink text-white text-xs font-semibold"
                    >
                      Save issue
                    </button>
                  </div>
                </div>
              </form>
            )}

            {openStoreIssues.length === 0 ? (
              <div className="bg-white rounded-2xl border border-line p-5 text-center text-xs text-ink-subtle">
                No unresolved store issues or pending shift handoffs for {activeStore?.name}.
              </div>
            ) : (
              <div className="space-y-3">
                {openStoreIssues.map((issue) => (
                  <StoreIssueCard
                    key={issue.id}
                    issue={issue}
                    allRuns={storeRuns}
                    activeRole={activeRole}
                    currentUserUid={currentUserUid}
                    currentUserName={currentUserName}
                    memberLookup={memberLookup}
                    onOpenRun={onOpenRun}
                    onAcknowledge={() => onAcknowledgeIssue(issue.id)}
                    onAssign={(name, workaround) => onAssignIssue(issue.id, name, workaround)}
                    onAddUpdate={(text) => onAddIssueUpdate(issue.id, text)}
                    onResolve={(note) => onResolveIssue(issue.id, note)}
                    onReopen={(reason) => onReopenIssue(issue.id, reason)}
                  />
                ))}
              </div>
            )}

            {/* Recently Resolved Store Issues (Preserves Connected History & Reopen capability) */}
            {resolvedStoreIssues.length > 0 && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setShowResolvedIssues((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-muted hover:text-ink"
                >
                  {showResolvedIssues ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  <span>Recently Resolved Issues ({resolvedStoreIssues.length})</span>
                </button>
                {showResolvedIssues && (
                  <div className="space-y-2.5 mt-2.5">
                    {resolvedStoreIssues.map((issue) => (
                      <StoreIssueCard
                        key={issue.id}
                        issue={issue}
                        allRuns={storeRuns}
                        activeRole={activeRole}
                        currentUserUid={currentUserUid}
                        currentUserName={currentUserName}
                        memberLookup={memberLookup}
                        onOpenRun={onOpenRun}
                        onAcknowledge={() => onAcknowledgeIssue(issue.id)}
                        onAssign={(name, workaround) => onAssignIssue(issue.id, name, workaround)}
                        onAddUpdate={(text) => onAddIssueUpdate(issue.id, text)}
                        onResolve={(note) => onResolveIssue(issue.id, note)}
                        onReopen={(reason) => onReopenIssue(issue.id, reason)}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Recent & Active Checklist Runs for this Store */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                Checklist Runs ({storeRuns.length})
              </h2>
            </div>

            {storeRuns.length === 0 ? (
              <div className="bg-white rounded-2xl border border-line p-6 text-center text-sm text-ink-subtle">
                No runs started yet for {activeStore?.name}. Use{' '}
                <strong>Start opening</strong> or <strong>Start closing</strong> above.
              </div>
            ) : (
              <div className="bg-white rounded-2xl border border-line divide-y divide-line-faint overflow-hidden">
                {storeRuns.map((run) => {
                  const evalResult = evaluateChecklistRun(run);
                  const isSubmitted = run.status === 'submitted';
                  const displayOutcome = isSubmitted && run.outcome ? run.outcome : null;

                  return (
                    <button
                      key={run.id}
                      onClick={() => onOpenRun(run.id)}
                      className="w-full text-left px-4 py-3.5 hover:bg-paper transition-colors flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-ink">
                            {run.template_snapshot?.title ||
                              runChecklistLabel(run)}
                          </span>
                          <span className="text-xs text-ink-subtle">· {run.shift_label}</span>
                        </div>
                        <p className="text-xs text-ink-muted">
                          {formatOperationalDateDisplay(run.operational_date)} · Started by{' '}
                          {run.started_by_name ||
                            formatMemberLabel(
                              run.started_by,
                              memberLookup,
                              currentUserUid,
                              currentUserName
                            )}
                        </p>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <span className="text-xs font-medium text-ink-muted">
                          {evalResult.answeredItems}/{evalResult.totalItems} answered
                        </span>
                        {isSubmitted && displayOutcome ? (
                          <OutcomeBadge
                            label={displayOutcome.label}
                            tone={displayOutcome.tone}
                          />
                        ) : (
                          <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200/80">
                            In progress
                          </span>
                        )}
                        <ChevronRight className="w-4 h-4 text-ink-faint" />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* Inline Add Store Drawer/Card */}
      {showAddStore && (
        <form
          onSubmit={handleAddStoreSubmit}
          className="bg-white rounded-2xl border border-line p-5 space-y-4 shadow-sm"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-ink">Add Store Location</h3>
            <button
              type="button"
              onClick={() => setShowAddStore(false)}
              className="text-xs text-ink-subtle hover:text-ink"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              required
              value={newStoreName}
              onChange={(e) => setNewStoreName(e.target.value)}
              placeholder="Store name (e.g., Midtown)"
              className="px-3 py-2 rounded-xl bg-paper border border-line text-sm focus:border-brand focus:outline-none"
            />
            <input
              type="text"
              value={newStoreCode}
              onChange={(e) => setNewStoreCode(e.target.value)}
              placeholder="Code (e.g., STR-03)"
              className="px-3 py-2 rounded-xl bg-paper border border-line text-sm focus:border-brand focus:outline-none"
            />
            <select
              value={newStoreTz}
              onChange={(e) => setNewStoreTz(e.target.value)}
              aria-label="Store timezone"
              className="px-3 py-2 rounded-xl bg-paper border border-line text-sm focus:border-brand focus:outline-none"
            >
              <option value="America/New_York">Eastern (America/New_York)</option>
              <option value="America/Chicago">Central (America/Chicago)</option>
              <option value="America/Denver">Mountain (America/Denver)</option>
              <option value="America/Los_Angeles">Pacific (America/Los_Angeles)</option>
            </select>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-brand text-white text-xs font-semibold hover:bg-brand-hover"
            >
              Create Store
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function OperationalStatusCard({
  title,
  subtitle,
  type,
  run,
  storeIssues = [],
  handoffCount = 0,
  onStart,
  onOpenRun,
}) {
  const evalResult = run ? evaluateChecklistRun(run, storeIssues) : null;
  const isSubmitted = run?.status === 'submitted';

  return (
    <div className="bg-white rounded-2xl border border-line p-5 flex flex-col justify-between gap-4 shadow-2xs">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-subtle">
            Today’s {type === 'opening' ? 'Opening' : 'Closing'}
          </span>
          {!run ? (
            <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-sand text-ink-muted">
              Not started
            </span>
          ) : isSubmitted && run.outcome ? (
            <OutcomeBadge label={run.outcome.label} tone={run.outcome.tone} />
          ) : (
            <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200/80">
              In progress · {evalResult.answeredItems}/{evalResult.totalItems}
            </span>
          )}
        </div>

        <h3 className="text-lg font-bold text-ink">{title}</h3>
        <p className="text-xs text-ink-muted leading-relaxed">{subtitle}</p>

        {handoffCount > 0 && (
          <p className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200/80 rounded-lg px-2.5 py-1.5 flex items-center gap-1.5">
            <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" />
            {handoffCount} handoff issue{handoffCount === 1 ? '' : 's'} carried from previous shift
          </p>
        )}

        {run && evalResult && (
          <div className="pt-1 space-y-1">
            {evalResult.unresolvedBlocking.length > 0 && (
              <p className="text-xs font-medium text-red-700 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                {evalResult.unresolvedBlocking.length} blocking issue
                {evalResult.unresolvedBlocking.length === 1 ? '' : 's'} flagged
              </p>
            )}
            <p className="text-[11px] text-ink-subtle">
              {isSubmitted
                ? `Submitted by ${run.submitted_by_name}`
                : `Started by ${run.started_by_name}`}
            </p>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 pt-1">
        {run ? (
          <>
            <button
              onClick={() => onOpenRun(run.id)}
              className="flex-1 px-4 py-2.5 rounded-xl bg-ink hover:bg-ink-hover text-white text-xs font-semibold transition-colors"
            >
              {isSubmitted ? 'View submitted run' : 'Resume checklist'}
            </button>
            <button
              onClick={onStart}
              className="px-3 py-2.5 rounded-xl bg-sand hover:bg-surface-hover text-xs font-semibold text-ink-muted"
              title="Start an additional shift run"
            >
              New shift
            </button>
          </>
        ) : (
          <button
            onClick={onStart}
            className="w-full px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-semibold transition-colors"
          >
            {type === 'opening' ? 'Start opening' : 'Start closing'}
          </button>
        )}
      </div>
    </div>
  );
}

function OutcomeBadge({ label, tone }) {
  const styles =
    tone === 'positive'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
      : tone === 'warning'
      ? 'bg-amber-50 text-amber-800 border-amber-200'
      : tone === 'danger'
      ? 'bg-red-50 text-red-700 border-red-200'
      : 'bg-sand text-ink-muted border-line';

  return (
    <span className={`text-xs font-semibold px-2.5 py-0.5 rounded-full border ${styles}`}>
      {label}
    </span>
  );
}

// ============================================================================
// COMPONENT: STORE ISSUE & SHIFT HANDOFF CARD (Continuity & Resolution History)
// ============================================================================
function StoreIssueCard({
  issue,
  allRuns = [],
  activeRole = 'manager',
  currentUserUid = '',
  currentUserName = '',
  memberLookup = {},
  onOpenRun,
  onAcknowledge,
  onAssign,
  onAddUpdate,
  onResolve,
  onReopen,
}: any) {
  const [showUpdateInput, setShowUpdateInput] = useState(false);
  const [updateText, setUpdateText] = useState('');
  const [showAssignInput, setShowAssignInput] = useState(false);
  const [assigneeDraft, setAssigneeDraft] = useState(
    issue.owner_name || issue.assignee_name || ''
  );
  const [workaroundDraft, setWorkaroundDraft] = useState(issue.workaround || '');
  const [showResolveInput, setShowResolveInput] = useState(false);
  const [resolutionDraft, setResolutionDraft] = useState('');
  const [showReopenInput, setShowReopenInput] = useState(false);
  const [reopenDraft, setReopenDraft] = useState('');
  const [showHistory, setShowHistory] = useState(false);

  const isResolved = issue.status === 'resolved';
  const isAcknowledged = Boolean(issue.acknowledged_by);
  const isManagerRole = activeRole === 'manager' || activeRole === 'owner';
  const canAssign = isManagerRole;
  const canResolve = isManagerRole;
  const canReopen = isManagerRole;
  const rawOwner = issue.owner_name || issue.assignee_name || '';
  const ownerDisplay = rawOwner
    ? memberLookup[rawOwner]
      ? formatMemberLabel(rawOwner, memberLookup, currentUserUid, currentUserName)
      : rawOwner
    : '';
  const resolvedByDisplay =
    issue.resolved_by_name ||
    (issue.resolved_by
      ? memberLookup[issue.resolved_by]
        ? formatMemberLabel(issue.resolved_by, memberLookup, currentUserUid, currentUserName)
        : issue.resolved_by
      : '');
  const createdByDisplay =
    issue.created_by_name ||
    formatMemberLabel(issue.created_by, memberLookup, currentUserUid, currentUserName);
  const acknowledgedByDisplay =
    issue.acknowledged_by && memberLookup[issue.acknowledged_by]
      ? formatMemberLabel(issue.acknowledged_by, memberLookup, currentUserUid, currentUserName)
      : issue.acknowledged_by;

  const linkedRuns = useMemo(() => {
    const ids = new Set([issue.source_run_id, ...(issue.linked_run_ids || [])].filter(Boolean));
    return allRuns.filter((r) => ids.has(r.id));
  }, [allRuns, issue.source_run_id, issue.linked_run_ids]);

  return (
    <div
      className={`rounded-2xl border p-4 space-y-3 shadow-2xs transition-colors ${
        isResolved
          ? 'bg-paper border-line'
          : issue.blocking
          ? 'bg-white border-red-200'
          : 'bg-white border-line'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5">
        <div className="space-y-1.5">
          {/* Separate Status Dimensions: Issue Status vs Blocking vs Handoff Acknowledgment */}
          <div className="flex flex-wrap items-center gap-1.5">
            {isResolved ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                <Check className="w-3 h-3" />
                Resolved
              </span>
            ) : (
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200">
                {issue.status === 'in_progress' ? 'In Progress' : 'Open Issue'}
              </span>
            )}

            {issue.blocking && !isResolved && (
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200">
                Blocks Opening
              </span>
            )}

            {issue.flagged_for_next_opening && !isResolved && (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded bg-sand text-ink">
                <ArrowRightLeft className="w-3 h-3 text-brand" />
                From previous shift
              </span>
            )}

            {!isResolved &&
              (isAcknowledged ? (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded bg-cobalt/10 text-cobalt">
                  <CheckCheck className="w-3 h-3" />
                  Seen by {acknowledgedByDisplay}
                </span>
              ) : (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-100/80 text-amber-950">
                  Needs acknowledgment
                </span>
              ))}
          </div>

          <h3 className="text-sm font-bold text-ink">{issue.title}</h3>
          {issue.description && issue.description !== issue.title && (
            <p className="text-xs text-ink-muted">{issue.description}</p>
          )}

          {/* Workaround & Follow-up Owner */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs pt-0.5">
            {issue.workaround && (
              <span className="inline-flex items-center gap-1 font-medium text-cobalt bg-cobalt/8 px-2 py-0.5 rounded-md">
                <strong>Workaround:</strong> {issue.workaround}
              </span>
            )}
            <span className="text-ink-muted">
              <strong>Owner:</strong>{' '}
              {ownerDisplay ? (
                <span className="text-ink font-semibold">{ownerDisplay}</span>
              ) : (
                <span className="text-amber-800 font-medium">Unassigned</span>
              )}
            </span>
          </div>

          {isResolved && (issue.resolution_note || issue.resolved_note) && (
            <div className="bg-emerald-50/80 border border-emerald-200 rounded-xl px-3 py-2 text-xs text-emerald-950">
              <strong>Resolution ({resolvedByDisplay}):</strong> {issue.resolution_note || issue.resolved_note}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-subtle pt-0.5">
            <span>
              {issue.source_run_label ? (
                <>
                  Reported in <strong>{issue.source_run_label}</strong> by {createdByDisplay}
                </>
              ) : (
                <>Reported by {createdByDisplay}</>
              )}
            </span>
            {linkedRuns.length > 0 && onOpenRun && (
              <div className="inline-flex flex-wrap items-center gap-1">
                <span>· Connected runs:</span>
                {linkedRuns.map((lr) => (
                  <button
                    key={lr.id}
                    type="button"
                    onClick={() => onOpenRun(lr.id)}
                    className="underline font-medium text-cobalt hover:text-ink"
                  >
                    {runShortLabel(lr)} ({lr.operational_date})
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {!isResolved && !isAcknowledged && (
            <button
              type="button"
              onClick={onAcknowledge}
              title="Confirm you have seen this handoff. Does not mark the issue fixed."
              className="px-2.5 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200/80 text-amber-950 text-xs font-semibold transition-colors"
            >
              Acknowledge
            </button>
          )}
          {!isResolved && (
            <>
              {canAssign && (
                <button
                  type="button"
                  onClick={() => {
                    setAssigneeDraft(ownerDisplay);
                    setWorkaroundDraft(issue.workaround || '');
                    setShowAssignInput((v) => !v);
                  }}
                  className="px-2.5 py-1.5 rounded-xl bg-sand hover:bg-surface-hover text-xs font-semibold text-ink"
                >
                  {ownerDisplay ? 'Edit owner / workaround' : 'Assign owner'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowUpdateInput((v) => !v)}
                className="px-2.5 py-1.5 rounded-xl bg-sand hover:bg-surface-hover text-xs font-semibold text-ink"
              >
                Add update
              </button>
              {canResolve && (
                <button
                  type="button"
                  onClick={() => setShowResolveInput((v) => !v)}
                  className="px-2.5 py-1.5 rounded-xl bg-sage hover:bg-sage-hover text-white text-xs font-semibold transition-colors"
                >
                  Resolve
                </button>
              )}
            </>
          )}
          {isResolved && canReopen && onReopen && (
            <button
              type="button"
              onClick={() => setShowReopenInput((v) => !v)}
              className="px-2.5 py-1.5 rounded-xl bg-sand hover:bg-surface-hover text-xs font-semibold text-ink"
            >
              Reopen issue
            </button>
          )}
          {((issue.updates && issue.updates.length > 0) ||
            (issue.reopen_history && issue.reopen_history.length > 0)) && (
            <button
              type="button"
              onClick={() => setShowHistory((v) => !v)}
              className="px-2 py-1.5 rounded-xl text-xs font-medium text-ink-muted hover:bg-sand"
            >
              {showHistory ? 'Hide history' : `History (${(issue.updates || []).length})`}
            </button>
          )}
        </div>
      </div>

      {/* Expandable Shift Update & Reopen History */}
      {showHistory && (
        <div className="bg-paper rounded-xl border border-line p-3 space-y-1.5 text-xs">
          <p className="font-semibold text-ink-muted text-[11px] uppercase tracking-wider">
            Issue Continuity Log
          </p>
          {(issue.updates || []).map((upd) => (
            <div key={upd.id} className="text-ink-2">
              <span className="font-semibold text-ink">{upd.author_name}:</span> {upd.text}
            </div>
          ))}
          {(issue.reopen_history || []).map((re, idx) => (
            <div key={idx} className="text-amber-900">
              <strong>Reopened by {re.reopened_by}:</strong> “{re.reason}”
            </div>
          ))}
        </div>
      )}

      {/* Inline Owner & Workaround Editor */}
      {showAssignInput && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onAssign(assigneeDraft, workaroundDraft);
            setShowAssignInput(false);
          }}
          className="bg-paper rounded-xl border border-line p-3 space-y-2"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-semibold text-ink-muted mb-1">
                Follow-up Owner
              </label>
              <input
                type="text"
                value={assigneeDraft}
                onChange={(e) => setAssigneeDraft(e.target.value)}
                placeholder="e.g., Alex Rivera"
                className="w-full px-3 py-1.5 rounded-lg bg-white border border-line text-xs focus:border-brand focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-ink-muted mb-1">
                Temporary Workaround
              </label>
              <input
                type="text"
                value={workaroundDraft}
                onChange={(e) => setWorkaroundDraft(e.target.value)}
                placeholder="e.g., Use register 2"
                className="w-full px-3 py-1.5 rounded-lg bg-white border border-line text-xs focus:border-brand focus:outline-none"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAssignInput(false)}
              className="px-2.5 py-1 text-xs text-ink-muted"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-3 py-1 rounded-lg bg-ink text-white text-xs font-semibold"
            >
              Save
            </button>
          </div>
        </form>
      )}

      {/* Inline Add Update Input */}
      {showUpdateInput && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!updateText.trim()) return;
            onAddUpdate(updateText);
            setUpdateText('');
            setShowUpdateInput(false);
          }}
          className="flex items-center gap-2 pt-1"
        >
          <input
            type="text"
            value={updateText}
            onChange={(e) => setUpdateText(e.target.value)}
            placeholder="Concise shift update (no passwords or sensitive codes)..."
            className="flex-1 px-3 py-1.5 rounded-xl bg-paper border border-line text-xs focus:border-brand focus:outline-none"
          />
          <button
            type="submit"
            disabled={!updateText.trim()}
            className="px-3 py-1.5 rounded-xl bg-ink text-white text-xs font-semibold disabled:opacity-40"
          >
            Post
          </button>
        </form>
      )}

      {/* Inline Resolution Note Form */}
      {showResolveInput && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onResolve(resolutionDraft || 'Repaired and verified working.');
            setResolutionDraft('');
            setShowResolveInput(false);
          }}
          className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3 space-y-2"
        >
          <label className="block text-xs font-semibold text-emerald-950">
            Record resolution note (preserves links to original and subsequent runs)
          </label>
          <input
            type="text"
            required
            value={resolutionDraft}
            onChange={(e) => setResolutionDraft(e.target.value)}
            placeholder="e.g., Replaced frayed USB cable on Register 1 and printed test receipt..."
            className="w-full px-3 py-1.5 rounded-lg bg-white border border-emerald-200 text-xs focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowResolveInput(false)}
              className="px-2.5 py-1 text-xs text-ink-muted"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-3 py-1 rounded-lg bg-sage text-white text-xs font-semibold"
            >
              Confirm resolution
            </button>
          </div>
        </form>
      )}

      {/* Inline Reopen Issue Form */}
      {showReopenInput && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!reopenDraft.trim()) return;
            onReopen(reopenDraft);
            setReopenDraft('');
            setShowReopenInput(false);
          }}
          className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2"
        >
          <label className="block text-xs font-semibold text-amber-950">
            Why is this issue being reopened?
          </label>
          <input
            type="text"
            required
            value={reopenDraft}
            onChange={(e) => setReopenDraft(e.target.value)}
            placeholder="e.g., Printer disconnected again during midday rush..."
            className="w-full px-3 py-1.5 rounded-lg bg-white border border-amber-200 text-xs focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowReopenInput(false)}
              className="px-2.5 py-1 text-xs text-ink-muted"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-3 py-1 rounded-lg bg-amber-900 text-white text-xs font-semibold"
            >
              Reopen issue
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// ============================================================================
// MODAL: START OR RESUME CHECKLIST RUN (Prevents Accidental Duplicates)
// ============================================================================
function StartChecklistRunModal({
  templateId,
  getTemplates,
  stores: allStores,
  initialStoreId,
  existingRuns,
  unresolvedIssues = [],
  onClose,
  onUnavailable,
  onStart,
  onResume,
}: {
  templateId: string;
  getTemplates: (storeId: string) => StoreTemplate[];
  stores: any[];
  initialStoreId?: string;
  existingRuns: any[];
  unresolvedIssues?: any[];
  onClose: () => void;
  onUnavailable: (reason: 'store-gone' | 'template-gone') => void;
  onStart: (args: {
    storeId: string;
    templateId: string;
    operationalDate: string;
    shiftLabel: string;
    knownRunIds: string[];
  }) => void;
  onResume: (runId: string) => void;
}) {
  // Opening/closing exist in every store; a custom checklist belongs to one store.
  const stores = allStores.filter((st) => getTemplates(st.id).some((t) => t.id === templateId));
  const [storeId, setStoreId] = useState(
    stores.find((st) => st.id === initialStoreId)?.id || stores[0]?.id || ''
  );
  const selectedStore = stores.find((s) => s.id === storeId) || stores[0];
  const template = getTemplates(storeId).find((t) => t.id === templateId);
  const type = template ? templateKind(template) : templateId;
  const runNoun = type === 'custom' ? `"${template?.title || 'checklist'}"` : `${type}`;
  const defaultOpDate = selectedStore
    ? getOperationalDateInTimezone(selectedStore.timezone)
    : getTodayLocalYYYYMMDD();

  const [operationalDate, setOperationalDate] = useState(defaultOpDate);
  const [shiftLabel, setShiftLabel] = useState(
    template ? defaultShiftLabel(template) : 'Checklist'
  );
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);

  useEffect(() => {
    if (selectedStore) {
      setOperationalDate(getOperationalDateInTimezone(selectedStore.timezone));
      setConfirmDuplicate(false);
    }
  }, [storeId]);

  // Close instead of switching stores: a switch under the user's thumb could
  // start a run in a store they did not pick.
  const target = checkStartTarget(storeId, templateId, allStores, getTemplates);
  useEffect(() => {
    if (target !== 'ready') onUnavailable(target);
  }, [target]);

  const matchingRuns = existingRuns.filter(
    (r) =>
      r.store_id === storeId &&
      (type === 'custom' ? r.template_id === templateId : r.type === type) &&
      r.operational_date === operationalDate
  );

  // A confirmation only covers the runs that were listed when it was given.
  const matchingRunIds = matchingRuns.map((r) => r.id);
  useEffect(() => {
    setConfirmDuplicate(false);
  }, [[...matchingRunIds].sort().join()]);

  const storeHandoffIssues = unresolvedIssues.filter((i) => i.store_id === storeId);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (matchingRuns.length > 0 && !confirmDuplicate) {
      setConfirmDuplicate(true);
      return;
    }
    onStart({ storeId, templateId, operationalDate, shiftLabel, knownRunIds: matchingRunIds });
  };

  if (target !== 'ready') return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4"
    >
      <div className="bg-white w-full sm:max-w-md max-h-[90vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border border-line p-6 shadow-xl space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-cobalt">
              Store Operations
            </span>
            <h2 className="text-lg font-bold text-ink">
              {type === 'opening'
                ? 'Start Store Opening'
                : type === 'closing'
                ? 'Start Store Closing'
                : `Start ${template?.title || 'checklist'}`}
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-xl text-ink-subtle hover:bg-sand"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-ink-muted mb-1.5">Store</label>
            <select
              value={storeId}
              onChange={(e) => setStoreId(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-paper border border-line text-sm font-medium text-ink focus:border-brand focus:outline-none"
            >
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.timezone})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-ink-muted mb-1.5">
                Operational Date
              </label>
              <input
                type="date"
                required
                value={operationalDate}
                onChange={(e) => {
                  setOperationalDate(e.target.value);
                  setConfirmDuplicate(false);
                }}
                className="w-full px-3 py-2 rounded-xl bg-paper border border-line text-xs font-medium text-ink focus:border-brand focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-ink-muted mb-1.5">
                Shift Label
              </label>
              <input
                type="text"
                required
                value={shiftLabel}
                onChange={(e) => setShiftLabel(e.target.value)}
                placeholder="e.g., Morning Opening"
                className="w-full px-3 py-2 rounded-xl bg-paper border border-line text-xs font-medium text-ink focus:border-brand focus:outline-none"
              />
            </div>
          </div>

          {/* Unresolved Handoff Issues Preview before starting */}
          {storeHandoffIssues.length > 0 && (
            <div className="bg-paper border border-line rounded-2xl p-3.5 space-y-2">
              <p className="text-xs font-semibold text-ink flex items-center gap-1.5">
                <ArrowRightLeft className="w-3.5 h-3.5 text-brand" />
                {storeHandoffIssues.length} unresolved store issue
                {storeHandoffIssues.length === 1 ? '' : 's'} active
              </p>
              <ul className="space-y-1 text-xs text-ink-muted">
                {storeHandoffIssues.slice(0, 3).map((iss) => (
                  <li key={iss.id} className="truncate">
                    • {iss.title}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Duplicate Run Detection */}
          {matchingRuns.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="text-xs text-amber-900 space-y-1">
                  <p className="font-semibold">
                    A {runNoun} run already exists for {selectedStore?.name} on {operationalDate}.
                  </p>
                  <p>Resume the existing run to avoid duplicate records, or confirm an extra shift.</p>
                </div>
              </div>

              <div className="space-y-1.5">
                {matchingRuns.map((mr) => (
                  <button
                    type="button"
                    key={mr.id}
                    onClick={() => onResume(mr.id)}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-white border border-amber-200 hover:border-amber-400 text-xs font-semibold text-ink"
                  >
                    <span>
                      Resume: {mr.shift_label} ({mr.status === 'submitted' ? 'Submitted' : 'In progress'})
                    </span>
                    <ChevronRight className="w-4 h-4 text-amber-700" />
                  </button>
                ))}
              </div>

              <label className="flex items-center gap-2 text-xs text-amber-950 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmDuplicate}
                  onChange={(e) => setConfirmDuplicate(e.target.checked)}
                  className="rounded border-amber-400 text-brand focus:ring-brand"
                />
                <span>Create an additional {runNoun} run for a separate shift</span>
              </label>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl text-xs font-semibold text-ink-muted hover:bg-sand"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={matchingRuns.length > 0 && !confirmDuplicate}
              className="px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-40 text-white text-xs font-semibold transition-colors"
            >
              {matchingRuns.length > 0
                ? 'Start additional run'
                : template
                ? templateStartLabel(template)
                : 'Start'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// VIEW 6: CHECKLIST RUN EXECUTION & SUBMISSION VIEW
// ============================================================================
function ChecklistRunDetailView({
  run,
  allStoreRuns = [],
  storeIssues = [],
  activeRole,
  onChangeRole,
  isDemo,
  currentUserUid = '',
  currentUserName = '',
  memberLookup = {},
  onBack,
  onOpenRun,
  onUpdateResponse,
  onAcknowledgeIssue,
  onAssignIssue,
  onAddIssueUpdate,
  onResolveIssue,
  onReopenIssue,
  onSubmitRun,
  onReopenRun,
}: any) {
  const [waivingItemId, setWaivingItemId] = useState(null);
  const [waiverReason, setWaiverReason] = useState('');
  const [showReopenBox, setShowReopenBox] = useState(false);
  const [reopenReason, setReopenReason] = useState('');

  const isSubmitted = run.status === 'submitted';
  const activeStoreIssues = useMemo(
    () => storeIssues.filter((i) => i.status !== 'resolved'),
    [storeIssues]
  );
  const evaluation = useMemo(
    () => evaluateChecklistRun(run, storeIssues),
    [run, storeIssues]
  );
  const sections = run.template_snapshot?.sections || [];

  const handleApplyWaiver = (itemId: string) => {
    if (activeRole !== 'manager' || !waiverReason.trim()) return;
    onUpdateResponse(itemId, {
      waived: true,
      waiver_reason: waiverReason.trim(),
      waiver_actor: isDemo ? 'Manager (Current Session)' : currentUserUid,
      waiver_actor_name: currentUserName || 'Manager',
      waiver_at: Date.now(),
    });
    setWaivingItemId(null);
    setWaiverReason('');
  };

  return (
    <div className="space-y-6 pb-10">
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-2">
        <button
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-muted hover:text-ink py-1 px-2 -ml-2 rounded-lg"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Store Ops</span>
        </button>

        {isDemo && (
          <div className="flex items-center gap-2">
            <div className="inline-flex items-center gap-1 bg-sand p-0.5 rounded-xl border border-line">
              <button
                type="button"
                onClick={() => onChangeRole('manager')}
                className={`px-2 py-1 rounded-lg text-[11px] font-semibold ${
                  activeRole === 'manager' ? 'bg-white text-ink shadow-2xs' : 'text-ink-muted'
                }`}
              >
                Manager
              </button>
              <button
                type="button"
                onClick={() => onChangeRole('team_member')}
                className={`px-2 py-1 rounded-lg text-[11px] font-semibold ${
                  activeRole === 'team_member'
                    ? 'bg-white text-ink shadow-2xs'
                    : 'text-ink-muted'
                }`}
              >
                Team Member
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Run Header & Live Outcome Card */}
      <div className="bg-white rounded-2xl border border-line p-5 sm:p-6 shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted mb-1">
              <span className="font-semibold text-cobalt">{run.store_name}</span>
              <span>·</span>
              <span>{formatOperationalDateDisplay(run.operational_date)}</span>
              <span>·</span>
              <span>{run.shift_label}</span>
              <span className="text-[11px] px-1.5 py-0.2 rounded bg-sand text-ink-subtle">
                Snapshot v{run.template_version || 1}
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-ink">
              {run.template_snapshot?.title || 'Checklist Run'}
            </h1>
            <p className="text-xs text-ink-subtle mt-1">
              Started by{' '}
              {run.started_by_name ||
                formatMemberLabel(
                  run.started_by,
                  memberLookup,
                  currentUserUid,
                  currentUserName
                )}{' '}
              · Timezone: {run.store_timezone}
            </p>
          </div>

          <div className="flex flex-col items-start sm:items-end gap-1.5">
            {isSubmitted ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full bg-ink text-white">
                <Lock className="w-3 h-3" />
                Submitted (Read-only)
              </span>
            ) : (
              <span className="text-xs font-semibold px-3 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                In Progress · {evaluation.answeredItems}/{evaluation.totalItems}
              </span>
            )}
          </div>
        </div>

        {/* Live or Final Outcome Explanation Box */}
        <div
          className={`rounded-xl p-3.5 border space-y-2.5 ${
            (isSubmitted && run.outcome ? run.outcome.tone : evaluation.outcomeTone) === 'positive'
              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
              : (isSubmitted && run.outcome ? run.outcome.tone : evaluation.outcomeTone) ===
                'warning'
              ? 'bg-amber-50/80 border-amber-200 text-amber-950'
              : 'bg-red-50/70 border-red-200 text-red-950'
          }`}
        >
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider opacity-75">
                {isSubmitted ? 'Submitted Outcome (Historical)' : 'Current Readiness / Outcome'}
              </span>
              <OutcomeBadge
                label={isSubmitted && run.outcome ? run.outcome.label : evaluation.outcomeLabel}
                tone={isSubmitted && run.outcome ? run.outcome.tone : evaluation.outcomeTone}
              />
            </div>
            <p className="text-xs leading-relaxed pt-0.5">
              {isSubmitted && run.outcome ? run.outcome.reason : evaluation.outcomeReason}
            </p>
          </div>

          {/* Explainable Readiness Breakdown: "Needs attention" vs "Can wait" */}
          {!isSubmitted &&
            (evaluation.unresolvedBlocking.length > 0 ||
              evaluation.nonBlockingIssues.length > 0) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-black/10 text-xs">
                {evaluation.unresolvedBlocking.length > 0 && (
                  <div>
                    <p className="font-bold text-red-900 mb-1">
                      Needs attention (Blocks opening):
                    </p>
                    <ul className="list-disc pl-4 space-y-0.5 text-red-950">
                      {evaluation.unresolvedBlocking.map((b, idx) => (
                        <li key={idx}>
                          {b.effectiveIssue?.title || b.resp?.issue_title || b.item.title}
                          {(b.effectiveIssue?.owner_name || b.resp?.owner_name) &&
                            ` — ${b.effectiveIssue?.owner_name || b.resp?.owner_name}`}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {evaluation.nonBlockingIssues.length > 0 && (
                  <div>
                    <p className="font-bold text-amber-950 mb-1">
                      Can wait (Tracked non-blocking issues):
                    </p>
                    <ul className="list-disc pl-4 space-y-0.5 text-amber-950">
                      {evaluation.nonBlockingIssues.map((nb, idx) => (
                        <li key={idx}>
                          {nb.effectiveIssue?.title || nb.resp?.issue_title || nb.item.title}
                          {(nb.effectiveIssue?.workaround || nb.resp?.workaround) &&
                            ` (Workaround: ${
                              nb.effectiveIssue?.workaround || nb.resp?.workaround
                            })`}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

          {/* Historical Submission vs Current Issue Status Comparison */}
          {isSubmitted &&
            run.outcome?.submitted_issues_snapshot &&
            run.outcome.submitted_issues_snapshot.length > 0 && (
              <div className="pt-2 border-t border-black/10 space-y-1.5 text-xs">
                <p className="font-bold uppercase tracking-wider text-[10px] opacity-80">
                  Issue Status: At Submission vs. Now
                </p>
                <div className="space-y-1.5">
                  {run.outcome.submitted_issues_snapshot.map((snap) => {
                    const liveIssue = storeIssues.find((i) => i.id === snap.issue_id);
                    const isNowResolved = liveIssue?.status === 'resolved';
                    return (
                      <div
                        key={snap.issue_id}
                        className="bg-white/80 rounded-lg px-3 py-2 border border-black/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5"
                      >
                        <div>
                          <span className="font-semibold text-ink">{snap.title}</span>
                          {snap.workaround_at_submission && (
                            <span className="text-ink-muted ml-2">
                              (Workaround: {snap.workaround_at_submission})
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] shrink-0">
                          <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-medium">
                            At submission: Unresolved
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded font-semibold ${
                              isNowResolved
                                ? 'bg-emerald-100 text-emerald-900'
                                : 'bg-sand text-ink-muted'
                            }`}
                          >
                            Current status:{' '}
                            {isNowResolved
                              ? `Resolved by ${
                                  liveIssue.resolved_by_name ||
                                  (liveIssue.resolved_by && memberLookup[liveIssue.resolved_by]
                                    ? formatMemberLabel(
                                        liveIssue.resolved_by,
                                        memberLookup,
                                        currentUserUid,
                                        currentUserName
                                      )
                                    : liveIssue.resolved_by)
                                }`
                              : liveIssue?.status === 'in_progress'
                              ? 'In progress'
                              : 'Open'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
        </div>

        {/* Reopen History Audit Trail (if ever reopened) */}
        {run.reopen_history && run.reopen_history.length > 0 && (
          <div className="bg-paper rounded-xl border border-line p-3 text-xs space-y-1">
            <p className="font-semibold text-ink-muted">Reopen History</p>
            {run.reopen_history.map((entry, i) => (
              <p key={i} className="text-ink-subtle">
                Reopened by <strong>{entry.reopened_by_name}</strong>: “{entry.reason}”
              </p>
            ))}
          </div>
        )}
      </div>

      {/* Prominent Handoff Issues Banner during Store Opening */}
      {run.type === 'opening' && activeStoreIssues.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-bold uppercase tracking-wider text-amber-900 flex items-center gap-1.5">
              <ArrowRightLeft className="w-3.5 h-3.5 text-brand" />
              From the Previous Shift ({activeStoreIssues.length})
            </h2>
            <span className="text-[11px] text-ink-subtle">
              Acknowledge means “I have seen this” — it does not mark the issue fixed
            </span>
          </div>

          <div className="space-y-2.5">
            {activeStoreIssues.map((issue) => (
              <StoreIssueCard
                key={issue.id}
                issue={issue}
                allRuns={allStoreRuns}
                activeRole={activeRole}
                currentUserUid={currentUserUid}
                currentUserName={currentUserName}
                memberLookup={memberLookup}
                onOpenRun={onOpenRun}
                onAcknowledge={() => onAcknowledgeIssue(issue.id)}
                onAssign={(name, workaround) => onAssignIssue(issue.id, name, workaround)}
                onAddUpdate={(text) => onAddIssueUpdate(issue.id, text)}
                onResolve={(note) => onResolveIssue(issue.id, note)}
                onReopen={(reason) => onReopenIssue(issue.id, reason)}
              />
            ))}
          </div>
        </section>
      )}

      {/* Checklist Sections & Structured Items */}
      <div className="space-y-6">
        {sections.map((section) => (
          <section key={section.id} className="space-y-2.5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-ink-muted px-1">
              {section.title}
            </h2>

            <div className="bg-white rounded-2xl border border-line divide-y divide-line-faint overflow-hidden shadow-2xs">
              {(section.items || []).map((item) => {
                const resp = run.responses?.[item.id] || {};
                const unfavorable = isItemResponseUnfavorable(item, resp);
                const isWaived = Boolean(resp.waived);
                const isMissingRequired = item.required && !resp.answered && !isWaived;
                const answeredBy = !resp.answered
                  ? ''
                  : resp.updated_by_name && !memberLookup[resp.updated_by_name]
                  ? resp.updated_by_name
                  : formatMemberLabel(
                      resp.updated_by || resp.updated_by_name,
                      memberLookup,
                      currentUserUid,
                      currentUserName
                    );
                const waiverLabel =
                  resp.waiver_actor_name ||
                  formatMemberLabel(resp.waiver_actor, memberLookup, currentUserUid, currentUserName);
                const waivedBy = !isWaived
                  ? ''
                  : waiverLabel && waiverLabel !== 'Teammate'
                  ? waiverLabel
                  : 'a manager';

                return (
                  <div key={item.id} className="p-4 sm:p-5 space-y-3">
                    {/* Item Title & Badges */}
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-ink leading-snug">
                          {item.title}
                        </p>
                        {item.instructions && (
                          <p className="text-xs text-ink-subtle">{item.instructions}</p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {item.required && (
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${
                              isMissingRequired
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : 'bg-sand text-ink-muted border-transparent'
                            }`}
                          >
                            Required
                          </span>
                        )}
                        {item.blocking && (
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${
                              unfavorable
                                ? 'bg-red-50 text-red-700 border-red-200'
                                : 'bg-sand text-ink-muted border-transparent'
                            }`}
                          >
                            Blocking
                          </span>
                        )}
                        {isWaived && (
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${
                              resp.answered
                                ? 'bg-sand text-ink-muted border-transparent'
                                : 'bg-purple-50 text-purple-800 border-purple-200'
                            }`}
                          >
                            {resp.answered ? 'Waived earlier' : 'Waived'}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Structured Response Input Controls */}
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {item.response_type === 'checkbox' && (
                        <button
                          type="button"
                          disabled={isSubmitted}
                          onClick={() =>
                            onUpdateResponse(item.id, {
                              answered: !resp.value,
                              value: !resp.value,
                            })
                          }
                          className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors disabled:opacity-60 ${
                            resp.answered && resp.value === true
                              ? 'bg-sage border-sage text-white'
                              : 'bg-paper border-line text-ink hover:border-line-strong'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>{resp.answered && resp.value ? 'Completed' : 'Mark complete'}</span>
                        </button>
                      )}

                      {item.response_type === 'yes_no' && (
                        <div className="inline-flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isSubmitted}
                            onClick={() =>
                              onUpdateResponse(item.id, {
                                answered: true,
                                value: 'yes',
                                report_problem_open: false,
                              })
                            }
                            className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors disabled:opacity-60 ${
                              resp.answered && resp.value === 'yes'
                                ? 'bg-sage border-sage text-white'
                                : 'bg-paper border-line text-ink hover:border-line-strong'
                            }`}
                          >
                            Working / Yes
                          </button>
                          <button
                            type="button"
                            disabled={isSubmitted}
                            onClick={() =>
                              onUpdateResponse(item.id, {
                                answered: true,
                                value: 'no',
                                report_problem_open: true,
                              })
                            }
                            className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors disabled:opacity-60 ${
                              resp.answered && resp.value === 'no'
                                ? 'bg-red-600 border-red-600 text-white'
                                : 'bg-paper border-line text-ink hover:border-line-strong'
                            }`}
                          >
                            Problem / No
                          </button>
                          {item.allow_na && (
                            <button
                              type="button"
                              disabled={isSubmitted}
                              onClick={() =>
                                onUpdateResponse(item.id, {
                                  answered: true,
                                  value: 'na',
                                  report_problem_open: false,
                                })
                              }
                              className={`px-3 py-2 rounded-xl text-xs font-semibold border transition-colors disabled:opacity-60 ${
                                resp.answered && resp.value === 'na'
                                  ? 'bg-slate border-slate text-white'
                                  : 'bg-paper border-line text-ink-muted hover:border-line-strong'
                              }`}
                            >
                              Not applicable
                            </button>
                          )}
                        </div>
                      )}

                      {item.response_type === 'number' && (
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min={0}
                            disabled={isSubmitted}
                            value={resp.answered && resp.value !== 'na' ? resp.value : ''}
                            placeholder="Enter count..."
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (raw === '') {
                                onUpdateResponse(item.id, { answered: false, value: null });
                              } else {
                                onUpdateResponse(item.id, {
                                  answered: true,
                                  value: Number(raw),
                                });
                              }
                            }}
                            className="w-36 px-3 py-2 rounded-xl bg-paper border border-line text-xs font-semibold text-ink focus:border-brand focus:outline-none disabled:opacity-60"
                          />
                          {typeof item.min_acceptable === 'number' && (
                            <span className="text-[11px] text-ink-subtle">
                              Target: ≥ {item.min_acceptable}
                            </span>
                          )}
                        </div>
                      )}

                      {item.response_type === 'text' && (
                        <input
                          type="text"
                          disabled={isSubmitted}
                          value={resp.answered ? resp.value || '' : ''}
                          placeholder="Type shift note..."
                          onChange={(e) => {
                            const val = e.target.value;
                            onUpdateResponse(item.id, {
                              answered: val.trim().length > 0,
                              value: val,
                            });
                          }}
                          className="w-full px-3 py-2 rounded-xl bg-paper border border-line text-xs text-ink focus:border-brand focus:outline-none disabled:opacity-60"
                        />
                      )}

                      {/* Quick "Report problem" button on any item */}
                      {!isSubmitted &&
                        item.response_type !== 'text' &&
                        !unfavorable &&
                        !resp.report_problem_open && (
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateResponse(item.id, {
                                report_problem_open: true,
                                flagged_for_next_opening: run.type === 'closing',
                              })
                            }
                            className="text-xs font-medium text-ink-subtle hover:text-brand px-2 py-1"
                          >
                            + Report problem
                          </button>
                        )}

                      {/* Authorized Waiver Control for Unanswered Required Items (Cannot bypass blocking unfavorable responses) */}
                      {!isSubmitted &&
                        item.required &&
                        !resp.answered &&
                        !isWaived &&
                        activeRole === 'manager' && (
                          <button
                            type="button"
                            onClick={() => {
                              setWaivingItemId(item.id);
                              setWaiverReason('');
                            }}
                            className="ml-auto text-xs font-semibold text-purple-700 hover:underline px-2 py-1"
                          >
                            Authorize waiver
                          </button>
                        )}
                    </div>
                    {/* Progressive Issue Capture & Existing-Issue Linker */}
                    {(unfavorable ||
                      resp.report_problem_open ||
                      resp.linked_issue_id ||
                      (resp.issue_note && resp.issue_note.trim().length > 0) ||
                      (resp.issue_title && resp.issue_title.trim().length > 0)) && (
                      <div
                        className={`rounded-xl p-3.5 border space-y-3 ${
                          unfavorable || resp.blocks_opening
                            ? 'bg-red-50/60 border-red-200'
                            : 'bg-paper border-line'
                        }`}
                      >
                        {/* Step 4 Support: Link to an existing store issue or create a separate issue */}
                        {storeIssues.length > 0 && !isSubmitted && (
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-black/10">
                            <label className="text-[11px] font-semibold text-ink-muted">
                              Continuity — Link to existing store issue or create separate:
                            </label>
                            <select
                              value={resp.linked_issue_id || ''}
                              onChange={(e) => {
                                const chosenId = e.target.value || null;
                                const chosenIssue = storeIssues.find((i) => i.id === chosenId);
                                if (chosenIssue) {
                                  onUpdateResponse(item.id, {
                                    linked_issue_id: chosenIssue.id,
                                    issue_title: chosenIssue.title,
                                    issue_note: chosenIssue.description || '',
                                    workaround: chosenIssue.workaround || '',
                                    owner_name:
                                      chosenIssue.owner_name || chosenIssue.assignee_name || '',
                                    blocks_opening: Boolean(chosenIssue.blocking),
                                    flagged_for_next_opening: true,
                                  });
                                } else {
                                  onUpdateResponse(item.id, { linked_issue_id: null });
                                }
                              }}
                              className="px-2.5 py-1 rounded-lg bg-white border border-line text-xs font-medium text-ink"
                            >
                              <option value="">+ Create a separate issue</option>
                              {storeIssues.map((iss) => (
                                <option key={iss.id} value={iss.id}>
                                  Link existing: {iss.title} (
                                  {iss.status === 'resolved' ? 'Resolved' : 'Open'})
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        {/* Show Linked Issue Status Banner if linked */}
                        {resp.linked_issue_id &&
                          (() => {
                            const linked = storeIssues.find((i) => i.id === resp.linked_issue_id);
                            if (!linked) return null;
                            return (
                              <div className="bg-white rounded-lg px-3 py-2 border border-line flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span>
                                  Linked to continuous issue: <strong>{linked.title}</strong>
                                  {linked.workaround && ` · Workaround: ${linked.workaround}`}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded font-semibold text-[11px] ${
                                    linked.status === 'resolved'
                                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                      : 'bg-amber-50 text-amber-900 border border-amber-200'
                                  }`}
                                >
                                  {linked.status === 'resolved'
                                    ? `Resolved by ${
                                        linked.resolved_by_name ||
                                        (linked.resolved_by && memberLookup[linked.resolved_by]
                                          ? formatMemberLabel(
                                              linked.resolved_by,
                                              memberLookup,
                                              currentUserUid,
                                              currentUserName
                                            )
                                          : linked.resolved_by)
                                      }`
                                    : `Current status: ${
                                        linked.status === 'in_progress' ? 'In progress' : 'Open'
                                      }`}
                                </span>
                              </div>
                            );
                          })()}

                        {/* Progressive Fields: Title, Details, Workaround, Owner */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[11px] font-semibold text-ink-muted mb-1">
                              Short issue title
                            </label>
                            <input
                              type="text"
                              disabled={isSubmitted}
                              value={resp.issue_title || ''}
                              onChange={(e) =>
                                onUpdateResponse(item.id, { issue_title: e.target.value })
                              }
                              placeholder="e.g., Receipt printer disconnects"
                              className="w-full bg-white px-3 py-1.5 rounded-lg border border-line text-xs text-ink focus:border-brand focus:outline-none disabled:opacity-70"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-ink-muted mb-1">
                              Temporary workaround
                            </label>
                            <input
                              type="text"
                              disabled={isSubmitted}
                              value={resp.workaround || ''}
                              onChange={(e) =>
                                onUpdateResponse(item.id, { workaround: e.target.value })
                              }
                              placeholder="e.g., Use register 2"
                              className="w-full bg-white px-3 py-1.5 rounded-lg border border-line text-xs text-ink focus:border-brand focus:outline-none disabled:opacity-70"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[11px] font-semibold text-ink-muted mb-1">
                              What happened? (Details)
                            </label>
                            <input
                              type="text"
                              disabled={isSubmitted}
                              value={resp.issue_note || ''}
                              onChange={(e) =>
                                onUpdateResponse(item.id, { issue_note: e.target.value })
                              }
                              placeholder="e.g., Register 1 loses connection intermittently..."
                              className="w-full bg-white px-3 py-1.5 rounded-lg border border-line text-xs text-ink focus:border-brand focus:outline-none disabled:opacity-70"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-ink-muted mb-1">
                              Follow-up owner (if known)
                            </label>
                            <input
                              type="text"
                              disabled={isSubmitted}
                              value={resp.owner_name || ''}
                              onChange={(e) =>
                                onUpdateResponse(item.id, { owner_name: e.target.value })
                              }
                              placeholder="e.g., Alex Rivera"
                              className="w-full bg-white px-3 py-1.5 rounded-lg border border-line text-xs text-ink focus:border-brand focus:outline-none disabled:opacity-70"
                            />
                          </div>
                        </div>

                        {/* Toggles: Carry into next opening & Blocks opening */}
                        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                          <div className="flex flex-wrap items-center gap-4">
                            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-ink cursor-pointer">
                              <input
                                type="checkbox"
                                disabled={isSubmitted}
                                checked={Boolean(resp.flagged_for_next_opening)}
                                onChange={(e) =>
                                  onUpdateResponse(item.id, {
                                    flagged_for_next_opening: e.target.checked,
                                  })
                                }
                                className="rounded border-line-strong text-brand focus:ring-brand"
                              />
                              <span>Carry into next opening</span>
                            </label>

                            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-red-800 cursor-pointer">
                              <input
                                type="checkbox"
                                disabled={isSubmitted || item.blocking}
                                checked={Boolean(item.blocking || resp.blocks_opening)}
                                onChange={(e) =>
                                  onUpdateResponse(item.id, {
                                    blocks_opening: e.target.checked,
                                  })
                                }
                                className="rounded border-line-strong text-red-600 focus:ring-red-600"
                              />
                              <span>Blocks opening</span>
                            </label>
                          </div>

                          {!isSubmitted && !unfavorable && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateResponse(item.id, {
                                  report_problem_open: false,
                                  issue_title: '',
                                  issue_note: '',
                                  workaround: '',
                                  owner_name: '',
                                  linked_issue_id: null,
                                  flagged_for_next_opening: false,
                                  blocks_opening: false,
                                })
                              }
                              className="text-[11px] text-ink-subtle hover:text-red-600"
                            >
                              Dismiss problem form
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Inline Waiver Form (Manager Only) */}
                    {waivingItemId === item.id && !isSubmitted && activeRole === 'manager' && (
                      <div className="bg-purple-50 border border-purple-200 rounded-xl p-3 space-y-2">
                        <label className="block text-xs font-semibold text-purple-950">
                          Authorized manager waiver reason (recorded in run history)
                        </label>
                        <input
                          type="text"
                          value={waiverReason}
                          onChange={(e) => setWaiverReason(e.target.value)}
                          placeholder="Why is this required check being waived today?"
                          className="w-full px-3 py-1.5 rounded-lg bg-white border border-purple-200 text-xs focus:outline-none"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setWaivingItemId(null);
                              setWaiverReason('');
                            }}
                            className="px-2.5 py-1 text-xs text-ink-muted"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={!waiverReason.trim()}
                            onClick={() => handleApplyWaiver(item.id)}
                            className="px-3 py-1 rounded-lg bg-purple-800 text-white text-xs font-semibold disabled:opacity-40"
                          >
                            Record waiver
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Attribution line */}
                    {(answeredBy || waivedBy) && (
                      <p className="text-[11px] text-ink-faint break-words">
                        {answeredBy && `Answered by ${answeredBy}`}
                        {answeredBy && waivedBy && ' · '}
                        {waivedBy &&
                          `${resp.answered ? 'Waived earlier' : 'Waived'} by ${waivedBy}: "${resp.waiver_reason || ''}"`}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      {/* Submission / Reopen Footer Card */}
      <div className="bg-white rounded-2xl border border-line p-5 shadow-sm space-y-4">
        {!isSubmitted ? (
          <>
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-ink">
                {run.type === 'opening'
                  ? 'Opening Summary & Sign-Off'
                  : run.type === 'closing'
                  ? 'Closing Handoff & Sign-Off'
                  : 'Checklist Sign-Off'}
              </h3>
              <p className="text-xs text-ink-muted">{evaluation.outcomeReason}</p>
            </div>

            {/* Closing Handoff Summary Preview */}
            {run.type === 'closing' && (
              <div className="bg-paper border border-line rounded-xl p-3 space-y-1.5 text-xs">
                <p className="font-semibold text-ink flex items-center gap-1.5">
                  <ArrowRightLeft className="w-3.5 h-3.5 text-brand" />
                  Issues queued for next opening shift
                </p>
                {(() => {
                  const flaggedItems = [];
                  sections.forEach((sec) => {
                    (sec.items || []).forEach((it) => {
                      const r = run.responses?.[it.id];
                      if (r?.flagged_for_next_opening) {
                        const linked = r.linked_issue_id
                          ? storeIssues.find((iss) => iss.id === r.linked_issue_id)
                          : null;
                        flaggedItems.push(
                          linked?.title ||
                            r.issue_title?.trim() ||
                            r.issue_note?.trim() ||
                            it.title
                        );
                      }
                    });
                  });
                  if (flaggedItems.length === 0) {
                    return (
                      <p className="text-ink-subtle">
                        No items marked for next opening. Toggle “Mark issue for next opening
                        handoff” on any flagged item above to carry it over.
                      </p>
                    );
                  }
                  return (
                    <ul className="list-disc pl-4 text-ink-2 space-y-0.5">
                      {flaggedItems.map((txt, idx) => (
                        <li key={idx}>{txt}</li>
                      ))}
                    </ul>
                  );
                })()}
              </div>
            )}

            {evaluation.missingRequired.length > 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 space-y-1">
                <p className="font-semibold">
                  Cannot submit yet — {evaluation.missingRequired.length} required item
                  {evaluation.missingRequired.length === 1 ? '' : 's'} unanswered:
                </p>
                <ul className="list-disc pl-4 space-y-0.5">
                  {evaluation.missingRequired.map(({ item }) => (
                    <li key={item.id}>{item.title}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
              <span className="text-xs text-ink-subtle">
                Once submitted, responses lock to preserve shift history.
              </span>
              <button
                type="button"
                disabled={!evaluation.canSubmit}
                onClick={onSubmitRun}
                className="px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-40 text-white text-xs font-semibold transition-colors"
              >
                {run.type === 'opening'
                  ? `Submit opening (${evaluation.outcomeLabel})`
                  : run.type === 'closing'
                  ? `Submit closing (${evaluation.outcomeLabel})`
                  : `Submit checklist (${evaluation.outcomeLabel})`}
              </button>
            </div>
          </>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <p className="text-sm font-bold text-ink">
                  Submitted as “{run.outcome?.label || evaluation.outcomeLabel}”
                </p>
                <p className="text-xs text-ink-subtle">
                  Submitted by{' '}
                  {run.submitted_by_name ||
                    formatMemberLabel(
                      run.submitted_by,
                      memberLookup,
                      currentUserUid,
                      currentUserName
                    )}{' '}
                  · Responses are locked.
                </p>
              </div>

              {activeRole === 'manager' && !showReopenBox && (
                <button
                  type="button"
                  onClick={() => setShowReopenBox(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sand hover:bg-surface-hover text-xs font-semibold text-ink"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  Reopen as Manager
                </button>
              )}
            </div>

            {showReopenBox && (
              <div className="bg-paper border border-line rounded-xl p-3.5 space-y-2.5">
                <label className="block text-xs font-semibold text-ink">
                  Reason for reopening (recorded in run history)
                </label>
                <input
                  type="text"
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  placeholder="e.g., POS terminal came back online after reboot..."
                  className="w-full px-3 py-2 rounded-lg bg-white border border-line text-xs focus:border-brand focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowReopenBox(false);
                      setReopenReason('');
                    }}
                    className="px-3 py-1.5 text-xs text-ink-muted"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!reopenReason.trim()}
                    onClick={() => {
                      onReopenRun(reopenReason);
                      setShowReopenBox(false);
                      setReopenReason('');
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-ink text-white text-xs font-semibold disabled:opacity-40"
                  >
                    Confirm reopen
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// COMPONENT: TASK QUICK-ADD INPUT (Supports Enter & Multiline Paste)
// ============================================================================
function TaskQuickAddInput({ placeholder, onAdd }) {
  const [value, setValue] = useState('');

  const handleSubmit = (e) => {
    e?.preventDefault();
    if (!value.trim()) return;
    const lines = value
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    onAdd(lines);
    setValue('');
  };

  const handlePaste = (e) => {
    const pasted = e.clipboardData?.getData('text');
    if (pasted && pasted.includes('\n')) {
      e.preventDefault();
      const lines = pasted
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length > 0) {
        onAdd(lines);
        setValue('');
      }
    }
  };

  return (
    <form onSubmit={handleSubmit} className="flex items-center gap-2">
      <div className="w-8 h-8 rounded-xl bg-paper flex items-center justify-center text-ink-faint shrink-0">
        <Plus className="w-4 h-4" />
      </div>
      <input
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onPaste={handlePaste}
        placeholder={placeholder}
        aria-label="New task title"
        className="flex-1 bg-transparent text-sm text-ink placeholder-ink-faint py-2 focus:outline-none"
      />
      {value.trim().length > 0 && (
        <button
          type="submit"
          className="px-3.5 py-1.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-semibold transition-colors shrink-0"
        >
          Add
        </button>
      )}
    </form>
  );
}

// ============================================================================
// COMPONENT: UNCLUTTERED TASK ROW
// ============================================================================
function TaskRow({ task, listBadge, onNavigateList, onToggle, onOpen, onDelete }) {
  const isCompleted = task.status === 'completed';
  const dueInfo = formatTaskDueLabel(task);

  return (
    <div className="group flex items-center gap-3 px-4 py-3.5 hover:bg-paper/80 transition-colors">
      {/* Tactile Animated Checkbox */}
      <button
        type="button"
        role="checkbox"
        aria-checked={isCompleted}
        aria-label={isCompleted ? `Reopen "${task.title}"` : `Complete "${task.title}"`}
        onClick={onToggle}
        className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
          isCompleted
            ? 'bg-sage border-sage text-white scale-95'
            : 'border-line-strong hover:border-brand bg-white'
        }`}
      >
        <Check
          className={`w-3.5 h-3.5 stroke-[3] transition-transform duration-200 ${
            isCompleted ? 'scale-100' : 'scale-0'
          }`}
        />
      </button>

      {/* Main Clickable Area -> Opens Task Detail Drawer */}
      <button
        type="button"
        onClick={onOpen}
        className="flex-1 min-w-0 text-left flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 focus:outline-none focus-visible:underline"
      >
        <div className="min-w-0 flex items-center gap-2">
          <span
            className={`text-sm leading-snug transition-colors truncate ${
              isCompleted ? 'line-through text-ink-faint' : 'text-ink font-medium'
            }`}
          >
            {task.title}
          </span>
          {task.notes && (
            <FileText
              className="w-3.5 h-3.5 text-ink-faint shrink-0"
              aria-label="Has notes"
            />
          )}
          {task.remind_at && !isCompleted && (
            <Bell className="w-3.5 h-3.5 text-ochre shrink-0" aria-label="Has a reminder set" />
          )}
        </div>

        {/* Restrained Metadata (List chip in Today view + Due date) */}
        <div className="flex items-center gap-2 shrink-0">
          {listBadge && (
            <span
              onClick={(e) => {
                if (onNavigateList) {
                  e.stopPropagation();
                  onNavigateList(listBadge.id);
                }
              }}
              className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-sand text-ink-muted hover:bg-line transition-colors"
            >
              {listBadge.title}
            </span>
          )}

          {dueInfo && (
            <span
              className={`inline-flex items-center gap-1 text-xs font-medium ${
                dueInfo.isOverdue
                  ? 'text-amber-700'
                  : dueInfo.isToday
                  ? 'text-brand'
                  : 'text-ink-subtle'
              }`}
            >
              <Calendar className="w-3 h-3" />
              {dueInfo.label}
            </span>
          )}
        </div>
      </button>

      {/* Quick Delete Action on Hover / Focus */}
      <button
        type="button"
        onClick={onDelete}
        aria-label={`Delete "${task.title}"`}
        className="p-1.5 rounded-lg text-ink-faint opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 hover:text-red-600 hover:bg-red-50 transition-all"
      >
        <Trash2 className="w-4 h-4" />
      </button>
    </div>
  );
}

// ============================================================================
// COMPONENT: SHARE LIST MODAL (Phase 2)
// ============================================================================
function ShareListModal({
  list,
  currentUserUid,
  currentUserName = '',
  memberLookup = {},
  isLocalMode,
  onClose,
  onAddMember,
  onRemoveMember,
}: any) {
  const [uidDraft, setUidDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);

  const removeMember = async (uid: string) => {
    if (removing) return;
    setRemoving(true);
    try {
      await onRemoveMember(uid);
    } finally {
      setRemoving(false);
    }
  };

  const members = list.is_shared ? list.members || [currentUserUid] : [currentUserUid];
  const isOwner = !list.owner_id || list.owner_id === currentUserUid;

  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(currentUserUid || '');
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      console.error('Clipboard unavailable:', err);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!uidDraft.trim() || busy) return;
    setBusy(true);
    await onAddMember(uidDraft);
    setBusy(false);
    setUidDraft('');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-list-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-[1px] p-0 sm:p-4"
    >
      <div className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl border border-line p-6 shadow-xl space-y-5">
        <div className="flex items-center justify-between">
          <h2 id="share-list-title" className="text-lg font-bold text-ink">
            Share list
          </h2>
          <button
            onClick={onClose}
            aria-label="Close sharing panel"
            className="p-1.5 rounded-xl text-ink-subtle hover:bg-sand"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {isLocalMode && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-900">
            <p className="font-semibold mb-1">Sharing needs cloud sync</p>
            <p>
              Your collaborator ID is below, but live sharing activates once Firebase credentials
              are configured &mdash; collaborators read each other&rsquo;s changes from the cloud
              database.
            </p>
          </div>
        )}

        <div className="space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-subtle">
            Your collaborator ID
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 px-3 py-2 rounded-xl bg-paper border border-line text-[11px] text-ink break-all min-w-0">
              {currentUserUid}
            </code>
            <button
              type="button"
              onClick={copyId}
              className="shrink-0 px-3 py-2 rounded-xl bg-ink text-white text-xs font-semibold hover:bg-ink-hover flex items-center gap-1.5"
            >
              <Copy className="w-3.5 h-3.5" />
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        {!isLocalMode && (
          <>
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-subtle">
                Collaborators
              </p>
              {members.map((uid) => (
                <div
                  key={uid}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-paper border border-line"
                >
                  <div className="min-w-0">
                    <span className="text-xs font-semibold text-ink">
                      {uid === currentUserUid
                        ? 'You'
                        : formatMemberLabel(uid, memberLookup, currentUserUid, currentUserName)}
                    </span>
                  </div>
                  {uid === currentUserUid ? (
                    <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-ink-subtle">
                      Owner
                    </span>
                  ) : isOwner ? (
                    <button
                      type="button"
                      onClick={() => removeMember(uid)}
                      disabled={removing}
                      className="shrink-0 text-xs font-semibold text-red-600 hover:bg-red-50 px-2 py-1 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Remove
                    </button>
                  ) : (
                    <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-ink-subtle">
                      Can edit
                    </span>
                  )}
                </div>
              ))}
            </div>

            {isOwner && (
              <form onSubmit={submit} className="space-y-2">
                <label
                  htmlFor="collab-uid"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-ink-subtle"
                >
                  Add collaborator by ID
                </label>
                <div className="flex gap-2">
                  <input
                    id="collab-uid"
                    type="text"
                    value={uidDraft}
                    onChange={(e) => setUidDraft(e.target.value)}
                    placeholder="Paste their collaborator ID"
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-paper border border-line text-xs text-ink focus:border-brand focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!uidDraft.trim() || busy}
                    className="shrink-0 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    Add
                  </button>
                </div>
                <p className="text-[11px] text-ink-faint">
                  Collaborators can view and edit every task on this list.
                </p>
              </form>
            )}
          </>
        )}

        <div className="pt-1 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-ink text-white text-xs font-semibold hover:bg-ink-hover"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// COMPONENT: CREATE LIST MODAL
// ============================================================================
function CreateListModal({ onClose, onCreate }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState('terracotta');
  const [icon, setIcon] = useState('layers');

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!title.trim()) return;
    onCreate({ title, description, color, icon });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-list-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-[1px] p-0 sm:p-4"
    >
      <div className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl border border-line p-6 shadow-xl space-y-5">
        <div className="flex items-center justify-between">
          <h2 id="create-list-title" className="text-lg font-bold text-ink">
            New List
          </h2>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-xl text-ink-subtle hover:bg-sand"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="list-title-input" className="block text-xs font-semibold text-ink-muted mb-1.5">
              List name
            </label>
            <input
              id="list-title-input"
              type="text"
              autoFocus
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Sunday Groceries, Kyoto Trip..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-paper border border-line text-sm text-ink focus:border-brand focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="list-desc-input" className="block text-xs font-semibold text-ink-muted mb-1.5">
              Description <span className="font-normal text-ink-faint-2">(optional)</span>
            </label>
            <input
              id="list-desc-input"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What is this list for?"
              className="w-full px-3.5 py-2.5 rounded-xl bg-paper border border-line text-sm text-ink focus:border-brand focus:outline-none"
            />
          </div>

          {/* Color & Icon Pickers */}
          <div className="grid grid-cols-2 gap-4 pt-1">
            <div>
              <span className="block text-xs font-semibold text-ink-muted mb-2">Color</span>
              <div className="flex flex-wrap gap-2">
                {LIST_COLORS.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    onClick={() => setColor(c.id)}
                    aria-label={c.name}
                    className={`w-7 h-7 rounded-full transition-transform ${
                      color === c.id ? 'scale-110 ring-2 ring-offset-2 ring-ink' : ''
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
              </div>
            </div>

            <div>
              <span className="block text-xs font-semibold text-ink-muted mb-2">Icon</span>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(LIST_ICONS).map(([key, IconComp]) => (
                  <button
                    type="button"
                    key={key}
                    onClick={() => setIcon(key)}
                    aria-label={`Icon ${key}`}
                    className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                      icon === key
                        ? 'bg-ink text-white'
                        : 'bg-sand text-ink-muted hover:bg-line'
                    }`}
                  >
                    <IconComp className="w-4 h-4" />
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl text-sm font-medium text-ink-muted hover:bg-sand"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!title.trim()}
              className="px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-40 text-white text-sm font-semibold transition-colors"
            >
              Create List
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// COMPONENT: TASK DETAIL DRAWER / PANEL
// ============================================================================
const toLocalInputValue = (iso) => {
  if (!iso) return '';
  const dt = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}T${p(dt.getHours())}:${p(dt.getMinutes())}`;
};
function TaskDetailDrawer({
  task,
  list,
  userUid,
  userName = '',
  memberLookup = {},
  onClose,
  onUpdate,
  onToggleComplete,
  onDelete,
}: any) {
  const [title, setTitle] = useState(task.title);
  const [notes, setNotes] = useState(task.notes || '');
  const [remindDraft, setRemindDraft] = useState(toLocalInputValue(task.remind_at));

  // Extract local date and optional time from task.due_date or task.due_at
  const initialDate = useMemo(() => {
    if (task.due_date) return task.due_date;
    if (task.due_at) {
      const dt = new Date(task.due_at);
      return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
        dt.getDate()
      ).padStart(2, '0')}`;
    }
    return '';
  }, [task.due_date, task.due_at]);

  const initialTime = useMemo(() => {
    if (task.due_at) {
      const dt = new Date(task.due_at);
      return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(
        2,
        '0'
      )}`;
    }
    return '';
  }, [task.due_at]);

  const [dateInput, setDateInput] = useState(initialDate);
  const [timeInput, setTimeInput] = useState(initialTime);

  useEffect(() => {
    setTitle(task.title);
    setNotes(task.notes || '');
    setDateInput(initialDate);
    setTimeInput(initialTime);
    setRemindDraft(toLocalInputValue(task.remind_at));
  }, [task.id, task.title, task.notes, initialDate, initialTime]);

  const handleSaveTitle = () => {
    const trimmed = title.trim();
    if (trimmed && trimmed !== task.title) {
      onUpdate({ title: trimmed });
    } else {
      setTitle(task.title);
    }
  };

  const handleSaveNotes = () => {
    if (notes !== (task.notes || '')) {
      onUpdate({ notes });
    }
  };

  const applyDeadline = (nextDate, nextTime) => {
    setDateInput(nextDate);
    setTimeInput(nextTime);

    if (!nextDate) {
      onUpdate({ due_date: null, due_at: null });
      return;
    }

    if (nextTime) {
      // Timed deadline stored as UTC ISO timestamp
      const [y, m, d] = nextDate.split('-').map(Number);
      const [hh, mm] = nextTime.split(':').map(Number);
      const localDt = new Date(y, m - 1, d, hh, mm, 0);
      onUpdate({ due_date: null, due_at: localDt.toISOString() });
    } else {
      // Date-only deadline stored as YYYY-MM-DD string
      onUpdate({ due_date: nextDate, due_at: null });
    }
  };

  const isCompleted = task.status === 'completed';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Task details"
      className="fixed inset-0 z-50 flex justify-end bg-black/30 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white h-full border-l border-line shadow-2xl flex flex-col justify-between overflow-y-auto"
      >
        <div className="p-6 space-y-6">
          {/* Top Bar */}
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-ink-subtle">
              {list ? list.title : 'Task Details'}
            </span>
            <button
              onClick={onClose}
              aria-label="Close task details"
              className="p-1.5 rounded-xl text-ink-subtle hover:bg-sand"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Complete Toggle & Editable Title */}
          <div className="flex items-start gap-3">
            <button
              type="button"
              onClick={onToggleComplete}
              aria-label={isCompleted ? 'Reopen task' : 'Complete task'}
              className={`mt-1 w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
                isCompleted
                  ? 'bg-sage border-sage text-white'
                  : 'border-line-strong hover:border-brand'
              }`}
            >
              {isCompleted && <Check className="w-3.5 h-3.5 stroke-[3]" />}
            </button>
            <textarea
              rows={2}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={handleSaveTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSaveTitle();
                }
              }}
              className={`flex-1 text-lg font-semibold bg-transparent resize-none focus:outline-none focus:bg-paper rounded-lg px-2 py-1 -mx-2 ${
                isCompleted ? 'line-through text-ink-faint' : 'text-ink'
              }`}
            />
          </div>

          {/* Notes */}
          <div className="space-y-1.5">
            <label htmlFor="task-notes-area" className="block text-xs font-semibold text-ink-muted">
              Notes
            </label>
            <textarea
              id="task-notes-area"
              rows={4}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              onBlur={handleSaveNotes}
              placeholder="Add helpful context, links, or details..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-paper border border-line text-sm text-ink placeholder-ink-faint focus:border-brand focus:outline-none"
            />
          </div>

          {/* Due Date & Optional Time */}
          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink-muted flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-brand" />
                Due Date
              </span>
              {dateInput && (
                <button
                  type="button"
                  onClick={() => applyDeadline('', '')}
                  className="text-xs text-ink-subtle hover:text-red-600"
                >
                  Clear date
                </button>
              )}
            </div>

            {/* Quick Date Chips */}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => applyDeadline(getTodayLocalYYYYMMDD(), timeInput)}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                  dateInput === getTodayLocalYYYYMMDD()
                    ? 'bg-brand/10 border-brand text-brand'
                    : 'bg-paper border-line text-ink-muted hover:border-line-strong'
                }`}
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => applyDeadline(getRelativeDateYYYYMMDD(1), timeInput)}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                  dateInput === getRelativeDateYYYYMMDD(1)
                    ? 'bg-brand/10 border-brand text-brand'
                    : 'bg-paper border-line text-ink-muted hover:border-line-strong'
                }`}
              >
                Tomorrow
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="due-date-picker" className="block text-[11px] text-ink-subtle mb-1">
                  Date
                </label>
                <input
                  id="due-date-picker"
                  type="date"
                  value={dateInput}
                  onChange={(e) => applyDeadline(e.target.value, e.target.value ? timeInput : '')}
                  className="w-full px-3 py-2 rounded-xl bg-paper border border-line text-xs text-ink focus:border-brand focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="due-time-picker" className="block text-[11px] text-ink-subtle mb-1">
                  Time <span className="text-ink-faint">(optional)</span>
                </label>
                <div className="relative">
                  <input
                    id="due-time-picker"
                    type="time"
                    disabled={!dateInput}
                    value={timeInput}
                    onChange={(e) => applyDeadline(dateInput, e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-paper border border-line text-xs text-ink disabled:opacity-50 focus:border-brand focus:outline-none"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Phase 2: assignment on shared lists | Phase 3: reminders */}
          <div className="pt-2 border-t border-line-faint space-y-2.5">
            <div className="flex items-center justify-between text-xs py-1 gap-2">
              <span className="text-ink-subtle flex items-center gap-1.5 shrink-0">
                <UserCheck className="w-3.5 h-3.5" />
                Assignee
              </span>
              {list && list.is_shared ? (
                <select
                  aria-label="Task assignee"
                  value={task.assignee_id || ''}
                  onChange={(e) => onUpdate({ assignee_id: e.target.value || null })}
                  className="px-2 py-1 rounded-lg bg-paper border border-line text-[11px] font-medium text-ink focus:border-brand focus:outline-none max-w-[60%] truncate"
                >
                  <option value="">Unassigned</option>
                  {(list.members || []).map((uid: string) => (
                    <option key={uid} value={uid}>
                      {uid === userUid
                        ? 'You'
                        : formatMemberLabel(uid, memberLookup, userUid, userName)}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="font-medium text-ink-muted">Just you</span>
              )}
            </div>
            <div className="flex items-center justify-between text-xs py-1 gap-2">
              <span className="text-ink-subtle flex items-center gap-1.5 shrink-0">
                <Bell className="w-3.5 h-3.5" />
                Remind me
              </span>
              <input
                type="datetime-local"
                aria-label="Reminder date and time"
                value={remindDraft}
                onChange={(e) => {
                  setRemindDraft(e.target.value);
                  onUpdate({
                    remind_at: e.target.value ? new Date(e.target.value).toISOString() : null,
                  });
                }}
                className="px-2 py-1 rounded-lg bg-paper border border-line text-[11px] text-ink focus:border-brand focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* Footer Delete Action */}
        <div className="p-4 border-t border-line bg-paper flex items-center justify-between">
          <button
            type="button"
            onClick={onDelete}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold text-red-600 hover:bg-red-50 transition-colors"
          >
            <Trash2 className="w-4 h-4" />
            Delete task
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-ink text-white text-xs font-semibold hover:bg-ink-hover"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// VIEW 1: TODAY VIEW (Due Today + Calm Overdue + Quick Capture)
// ============================================================================
function TodayView({
  todayTasks,
  overdueTasks,
  reminderTasks,
  lists,
  listMap,
  onToggleTask,
  onOpenTask,
  onDeleteTask,
  onAddTasks,
  onOpenCreateList,
  onLoadDemoData,
  onNavigateList,
}) {
  const [captureListId, setCaptureListId] = useState(lists[0]?.id || '');

  useEffect(() => {
    if (lists.length > 0 && (!captureListId || !lists.some((l) => l.id === captureListId))) {
      setCaptureListId(lists[0].id);
    }
  }, [lists, captureListId]);

  const todayFormatted = new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  return (
    <div className="space-y-8">
      <header>
        <p className="text-xs font-semibold uppercase tracking-wider text-brand mb-1">
          {todayFormatted}
        </p>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">Today</h1>
        <p className="text-sm text-ink-muted mt-1">
          Focus on what’s due today without losing track of earlier items.
        </p>
      </header>

      {/* Quick Capture into any list with Today's date */}
      {lists.length > 0 && (
        <div className="bg-white rounded-2xl border border-line p-3 shadow-2xs space-y-2">
          <TaskQuickAddInput
            placeholder="Add a task for today (or paste multiple lines)..."
            onAdd={(lines) => {
              const targetId = captureListId || lists[0]?.id;
              if (targetId) {
                onAddTasks(targetId, lines, { due_date: getTodayLocalYYYYMMDD() });
              }
            }}
          />
          <div className="flex items-center justify-between px-2 pt-1 border-t border-sand text-xs text-ink-subtle">
            <span>Saving to:</span>
            <select
              aria-label="Destination list for quick task"
              value={captureListId}
              onChange={(e) => setCaptureListId(e.target.value)}
              className="font-semibold text-ink bg-transparent focus:outline-none cursor-pointer"
            >
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.title}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Reminders (Phase 3) */}
      {reminderTasks.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-subtle flex items-center gap-1.5">
              <Bell className="w-3.5 h-3.5 text-ochre" />
              Reminders ({reminderTasks.length})
            </h2>
            <span className="text-[11px] text-ink-faint">Next up</span>
          </div>
          <div className="bg-white rounded-2xl border border-line shadow-2xs overflow-hidden divide-y divide-line-faint">
            {reminderTasks.map((t) => {
              const remindDt = new Date(t.remind_at);
              const when = remindDt.toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              });
              const isPast = t.remind_at < new Date().toISOString();
              return (
                <div key={t.id} className="flex items-center gap-3 px-4 py-3">
                  <Bell className="w-4 h-4 text-ochre shrink-0" />
                  <button
                    type="button"
                    onClick={() => onOpenTask(t)}
                    className="flex-1 min-w-0 text-left focus:outline-none focus-visible:underline"
                  >
                    <span className="text-sm font-medium text-ink truncate block">
                      {t.title}
                    </span>
                    {listMap[t.list_id] && (
                      <span className="text-[11px] text-ink-faint">{listMap[t.list_id].title}</span>
                    )}
                  </button>
                  <span
                    className={`text-[11px] font-semibold whitespace-nowrap ${
                      isPast ? 'text-amber-700' : 'text-ink-muted'
                    }`}
                  >
                    {when}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Calm Overdue Section */}
      {overdueTasks.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-amber-800">
              Earlier ({overdueTasks.length})
            </h2>
            <span className="text-[11px] text-ink-subtle">Ready whenever you are</span>
          </div>
          <div className="bg-white rounded-2xl border border-amber-200/80 divide-y divide-sand overflow-hidden shadow-2xs">
            {overdueTasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                listBadge={listMap[task.list_id]}
                onNavigateList={onNavigateList}
                onToggle={() => onToggleTask(task)}
                onOpen={() => onOpenTask(task)}
                onDelete={() => onDeleteTask(task)}
              />
            ))}
          </div>
        </section>
      )}

      {/* Due Today Section */}
      <section className="space-y-2.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted px-1">
          Due Today ({todayTasks.length})
        </h2>

        {todayTasks.length > 0 ? (
          <div className="bg-white rounded-2xl border border-line divide-y divide-sand overflow-hidden shadow-2xs">
            {todayTasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                listBadge={listMap[task.list_id]}
                onNavigateList={onNavigateList}
                onToggle={() => onToggleTask(task)}
                onOpen={() => onOpenTask(task)}
                onDelete={() => onDeleteTask(task)}
              />
            ))}
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-line p-8 text-center space-y-3">
            <div className="w-11 h-11 rounded-2xl bg-sage/10 text-sage flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div className="max-w-sm mx-auto space-y-1">
              <h3 className="text-base font-semibold text-ink">Your day is clear</h3>
              <p className="text-sm text-ink-muted">
                {lists.length === 0
                  ? 'Create a personal list or load sample lists to get started.'
                  : 'Nothing scheduled for today. Capture a task above or browse your lists.'}
              </p>
            </div>
            {lists.length === 0 && (
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                <button
                  onClick={onOpenCreateList}
                  className="px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-semibold"
                >
                  Create your first list
                </button>
                <button
                  onClick={onLoadDemoData}
                  className="px-4 py-2 rounded-xl bg-sand hover:bg-surface-hover text-ink text-xs font-semibold"
                >
                  Load sample lists
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

// ============================================================================
// VIEW 2: MY LISTS GRID VIEW
// ============================================================================
function MyListsView({ lists, tasks, onSelectList, onOpenCreateList, onLoadDemoData }) {
  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">My Lists</h1>
          <p className="text-sm text-ink-muted mt-1">
            Personal checklists for groceries, trips, projects, and everyday routines.
          </p>
        </div>
        <button
          onClick={onOpenCreateList}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-sm font-semibold shadow-2xs transition-colors shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>New List</span>
        </button>
      </header>

      {lists.length === 0 ? (
        <div className="bg-white rounded-2xl border border-line p-10 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-brand/10 text-brand flex items-center justify-center mx-auto">
            <Layers className="w-6 h-6" />
          </div>
          <div className="max-w-md mx-auto space-y-1">
            <h2 className="text-base font-semibold text-ink">No lists yet</h2>
            <p className="text-sm text-ink-muted">
              Turn anything you need to do into a clean, lightweight checklist.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              onClick={onOpenCreateList}
              className="px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-sm font-semibold"
            >
              Create a list
            </button>
            <button
              onClick={onLoadDemoData}
              className="px-4 py-2.5 rounded-xl bg-sand hover:bg-surface-hover text-ink text-sm font-semibold"
            >
              Load sample lists
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {lists.map((list) => {
            const colorObj = LIST_COLORS.find((c) => c.id === list.color) || LIST_COLORS[0];
            const IconComp = LIST_ICONS[list.icon] || Layers;
            const listTasks = tasks.filter((t) => t.list_id === list.id);
            const completedCount = listTasks.filter((t) => t.status === 'completed').length;
            const totalCount = listTasks.length;
            const pct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

            return (
              <button
                key={list.id}
                onClick={() => onSelectList(list.id)}
                className="text-left bg-white rounded-2xl border border-line hover:border-line-strong p-5 flex flex-col justify-between gap-4 shadow-2xs transition-all group"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span
                      className={`w-10 h-10 rounded-xl flex items-center justify-center ${colorObj.bg} ${colorObj.text}`}
                    >
                      <IconComp className="w-5 h-5" />
                    </span>
                    <ChevronRight className="w-4 h-4 text-ink-faint group-hover:translate-x-0.5 transition-transform" />
                  </div>
                  <div>
                    <h2 className="text-base font-bold text-ink group-hover:text-brand transition-colors">
                      {list.title}
                    </h2>
                    {list.description && (
                      <p className="text-xs text-ink-muted line-clamp-2 mt-0.5">
                        {list.description}
                      </p>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-xs text-ink-subtle">
                    <span>
                      {completedCount} of {totalCount} done
                    </span>
                    <span className="font-semibold text-ink">{pct}%</span>
                  </div>
                  <div className="h-1.5 w-full bg-sand rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{ width: `${pct}%`, backgroundColor: colorObj.hex }}
                    />
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// VIEW 3: LIST DETAIL VIEW
// ============================================================================
function ListDetailView({
  list,
  tasks,
  showCompleted,
  onToggleShowCompleted,
  isCelebrating,
  onBack,
  onUpdateList,
  onDeleteList,
  onAddTasks,
  onToggleTask,
  onOpenTask,
  onDeleteTask,
  onOpenShare,
}) {
  const [titleDraft, setTitleDraft] = useState(list.title);
  const [descDraft, setDescDraft] = useState(list.description || '');
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setTitleDraft(list.title);
    setDescDraft(list.description || '');
    setConfirmDelete(false);
  }, [list.id, list.title, list.description]);

  const colorObj = LIST_COLORS.find((c) => c.id === list.color) || LIST_COLORS[0];
  const IconComp = LIST_ICONS[list.icon] || Layers;

  const activeTasks = tasks.filter((t) => t.status !== 'completed');
  const completedTasks = tasks.filter((t) => t.status === 'completed');
  const totalCount = tasks.length;
  const pct = totalCount > 0 ? Math.round((completedTasks.length / totalCount) * 100) : 0;

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== list.title) {
      onUpdateList({ title: trimmed });
    } else {
      setTitleDraft(list.title);
    }
  };

  const commitDesc = () => {
    const trimmed = descDraft.trim();
    if (trimmed !== (list.description || '')) {
      onUpdateList({ description: trimmed });
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Navigation & Delete Control */}
      <div className="flex items-center justify-between">
        <button
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-muted hover:text-ink py-1 px-2 -ml-2 rounded-lg"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>My Lists</span>
        </button>

        {!confirmDelete ? (
          <div className="flex items-center gap-2">
            {onOpenShare && (
              <button
                onClick={onOpenShare}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-ink-subtle hover:text-ink hover:bg-sand transition-colors"
              >
                <Users className="w-3.5 h-3.5" />
                <span>{list.is_shared ? `Shared (${(list.members || []).length})` : 'Share'}</span>
              </button>
            )}
            <button
              onClick={() => setConfirmDelete(true)}
              aria-label="Delete list"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-ink-subtle hover:text-red-600 hover:bg-red-50 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete list</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 bg-red-50 border border-red-200 px-3 py-1.5 rounded-xl">
            <span className="text-xs font-medium text-red-800">Delete this list?</span>
            <button
              onClick={onDeleteList}
              className="text-xs font-bold text-red-700 hover:underline"
            >
              Yes, delete
            </button>
            <button
              onClick={() => setConfirmDelete(false)}
              className="text-xs text-ink-muted hover:underline ml-1"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {/* List Header Card */}
      <div className="bg-white rounded-2xl border border-line p-5 sm:p-6 shadow-2xs space-y-4">
        <div className="flex items-start gap-3.5">
          <div
            className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 mt-0.5 ${colorObj.bg} ${colorObj.text}`}
          >
            <IconComp className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0 space-y-1">
            <input
              type="text"
              aria-label="List title"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="w-full text-xl sm:text-2xl font-bold text-ink bg-transparent focus:outline-none focus:bg-paper rounded-lg px-2 py-0.5 -mx-2"
            />
            <input
              type="text"
              aria-label="List description"
              value={descDraft}
              onChange={(e) => setDescDraft(e.target.value)}
              onBlur={commitDesc}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              placeholder="Add a short description..."
              className="w-full text-sm text-ink-muted placeholder-ink-faint bg-transparent focus:outline-none focus:bg-paper rounded-lg px-2 py-0.5 -mx-2"
            />
          </div>
        </div>

        {/* Progress Bar */}
        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between text-xs text-ink-subtle">
            <span>
              {completedTasks.length} of {totalCount} completed
            </span>
            <span className="font-semibold text-ink">{pct}%</span>
          </div>
          <div className="h-2 w-full bg-sand rounded-full overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{ width: `${pct}%`, backgroundColor: colorObj.hex }}
            />
          </div>
        </div>
      </div>

      {/* Subtle One-Time Celebration Banner */}
      {isCelebrating && (
        <div className="bg-sage/10 border border-sage/30 rounded-2xl px-4 py-3 flex items-center gap-3 text-sm text-sage-deep">
          <Sparkles className="w-5 h-5 text-sage shrink-0" />
          <span className="font-medium">
            Everything on <strong>{list.title}</strong> is checked off. Nicely done!
          </span>
        </div>
      )}

      {/* Persistent Quick-Add Task Bar */}
      <div className="bg-white rounded-2xl border border-line px-4 py-2.5 shadow-2xs">
        <TaskQuickAddInput
          placeholder="Add a task (press Enter, or paste multiple lines)..."
          onAdd={onAddTasks}
        />
      </div>

      {/* Active Tasks */}
      <section className="space-y-2">
        {activeTasks.length > 0 ? (
          <div className="bg-white rounded-2xl border border-line divide-y divide-sand overflow-hidden shadow-2xs">
            {activeTasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                listBadge={null}
                onNavigateList={() => {}}
                onToggle={() => onToggleTask(task)}
                onOpen={() => onOpenTask(task)}
                onDelete={() => onDeleteTask(task)}
              />
            ))}
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-line p-8 text-center text-sm text-ink-subtle">
            {totalCount === 0
              ? 'No tasks yet. Type above or paste a list of items to get started.'
              : 'All tasks in this list are completed!'}
          </div>
        )}
      </section>

      {/* Collapsible Completed Tasks */}
      {completedTasks.length > 0 && (
        <section className="space-y-2 pt-2">
          <button
            type="button"
            onClick={onToggleShowCompleted}
            className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-subtle hover:text-ink px-1"
          >
            {showCompleted ? (
              <ChevronDown className="w-4 h-4" />
            ) : (
              <ChevronRight className="w-4 h-4" />
            )}
            <span>Completed ({completedTasks.length})</span>
          </button>

          {showCompleted && (
            <div className="bg-white/80 rounded-2xl border border-line divide-y divide-sand overflow-hidden">
              {completedTasks.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  listBadge={null}
                  onNavigateList={() => {}}
                  onToggle={() => onToggleTask(task)}
                  onOpen={() => onOpenTask(task)}
                  onDelete={() => onDeleteTask(task)}
                />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
