// pages/index.tsx
import { useEffect, useState, useRef } from "react";
import Head from "next/head";
import type { VocabWord } from "./api/generateWords";
import {
  getActivityLevel,
  migrateDailyActivityLog,
  type DailyActivityLog,
  type ReviewDirection,
} from "../lib/learning";

type TabType = "vocab" | "streak" | "progress" | "settings";

export type HapticsIntensity = "light" | "medium" | "strong";

const HAPTIC_PATTERNS: Record<
  HapticsIntensity,
  {
    flip: number | number[];
    hold: number | number[];
    swipe: number | number[];
    known: number | number[];
    repeat: number | number[];
    sample: number | number[];
  }
> = {
  light: {
    flip: 30,
    hold: 35,
    swipe: 22,
    known: 55,
    repeat: [35, 40, 35],
    sample: 55,
  },
  medium: {
    flip: 55,
    hold: 65,
    swipe: 35,
    known: 85,
    repeat: [55, 50, 55],
    sample: 85,
  },
  strong: {
    flip: 90,
    hold: 110,
    swipe: 55,
    known: [130, 45, 130],
    repeat: [90, 55, 90, 55, 90],
    sample: [130, 45, 130],
  },
};

export interface SRSRecord {
  text: string;
  czech: string;
  level: "B2" | "C1";
  theme?: string;
  phonetic?: string;
  definition?: string;
  collocations?: string[];
  examples?: { en: string; cz: string }[];
  direction?: ReviewDirection;
  stage: number; // 0: New, 1: 1d, 2: 3d, 3: 7d, 4: 14d, 5: 30d (Mastered)
  nextReviewDate: string; // YYYY-MM-DD
  lastReviewDate: string; // YYYY-MM-DD
  repetitions: number;
}

interface DayData {
  dayName: string;
  dateKey: string;
  count: number;
  isToday: boolean;
}

const SRS_INTERVALS_DAYS = [1, 3, 7, 14, 30, 60];
const FONT_SCALE_MIN = 85;
const FONT_SCALE_MAX = 125;
const FONT_SCALE_STEP = 5;
const ACTIVE_QUEUE_STORAGE_KEY = "vocab_active_queue_v1";
const LEVEL_FILTER_KEY = "vocab_level_filter_v1";
const TOPIC_FILTER_KEY = "vocab_topic_filter_v1";

type LevelFilter = "mix" | "B2" | "C1";

const TOPIC_OPTIONS: { value: string; label: string }[] = [
  { value: "all", label: "Všechna témata" },
  { value: "Práce", label: "Práce & Byznys" },
  { value: "Každodenní život", label: "Každodenní život" },
  { value: "Cestování", label: "Cestování" },
  { value: "Technologie", label: "Technologie" },
  { value: "Vztahy", label: "Vztahy & Komunikace" },
  { value: "Příroda", label: "Příroda & Zdraví" },
  { value: "Myšlení", label: "Myšlení & Psychologie" },
];

function getLocalDateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function readStoredJson<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}

async function showDailyReminder() {
  const options = {
    body: "Dej si pár minut procvičování slovíček.",
    icon: "/icon.svg",
    badge: "/icon.svg",
    tag: "daily-vocabulary-reminder",
    renotify: true,
  };

  if ("serviceWorker" in navigator) {
    const registration = await navigator.serviceWorker.ready;
    await registration.showNotification("Čas na angličtinu", options);
    return;
  }

  new Notification("Čas na angličtinu", options);
}

function addDaysToDate(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T12:00:00`);
  d.setDate(d.getDate() + days);
  return getLocalDateKey(d);
}

function playFanfareSound() {
  if (typeof window === "undefined") return;
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();

    const notes = [
      { freq: 523.25, time: 0.0, dur: 0.12 },
      { freq: 659.25, time: 0.12, dur: 0.12 },
      { freq: 783.99, time: 0.24, dur: 0.15 },
      { freq: 1046.5, time: 0.38, dur: 0.6 },
      { freq: 1318.51, time: 0.5, dur: 0.7 },
    ];

    notes.forEach((n) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(n.freq, ctx.currentTime + n.time);

      gain.gain.setValueAtTime(0, ctx.currentTime + n.time);
      gain.gain.linearRampToValueAtTime(0.25, ctx.currentTime + n.time + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + n.time + n.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + n.time);
      osc.stop(ctx.currentTime + n.time + n.dur);
    });
  } catch (e) {
    console.error("Audio fanfare error:", e);
  }
}

export default function Home() {
  const [currentTab, setCurrentTab] = useState<TabType>("vocab");
  const [words, setWords] = useState<VocabWord[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [showAnswer, setShowAnswer] = useState(false);
  const [dailyTarget, setDailyTarget] = useState(10);
  const [learnedToday, setLearnedToday] = useState(0);
  const [streak, setStreak] = useState(1);
  const [srsRecords, setSrsRecords] = useState<SRSRecord[]>([]);
  const [weeklyHistory, setWeeklyHistory] = useState<{ [dateKey: string]: number }>({});
  const [activityLog, setActivityLog] = useState<DailyActivityLog>({});
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hasLoadedPersistence, setHasLoadedPersistence] = useState(false);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);

  // Celebration & Modals
  const [showCelebration, setShowCelebration] = useState(false);
  const [showResetModal, setShowResetModal] = useState(false);

  // Install PWA state
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [hapticsEnabled, setHapticsEnabled] = useState(false);
  const [hapticsIntensity, setHapticsIntensity] = useState<HapticsIntensity>("strong");
  const [supportsVibration, setSupportsVibration] = useState(false);
  const [dailyReminderEnabled, setDailyReminderEnabled] = useState(false);
  const [dailyReminderTime, setDailyReminderTime] = useState("20:00");
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>("default");
  const [supportsNotifications, setSupportsNotifications] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [flipMode, setFlipMode] = useState<"tap" | "hold">("tap");
  const [fontScale, setFontScale] = useState(100);
  const [levelFilter, setLevelFilter] = useState<LevelFilter>("mix");
  const [topicFilter, setTopicFilter] = useState<string>("all");

  // Touch / Drag Swipe state
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [isFlyingOut, setIsFlyingOut] = useState<"left" | "right" | null>(null);
  const touchStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const swipeDirectionRef = useRef<"undecided" | "horizontal" | "vertical">("undecided");
  const canFlipFromPointerRef = useRef(false);
  const holdTimerRef = useRef<number | null>(null);
  const holdTriggeredRef = useRef(false);
  const swipeHapticStateRef = useRef<"none" | "left" | "right">("none");

  // Load persistence and PWA detection with forced Service Worker update
  useEffect(() => {
    if (typeof window !== "undefined") {
      const isStandaloneMode =
        window.matchMedia("(display-mode: standalone)").matches ||
        (window.navigator as any).standalone === true;
      setIsStandalone(isStandaloneMode);

      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.register("/sw.js").then((reg) => {
          reg.update();
        }).catch((error) => {
          console.warn("Service worker se nepodařilo zaregistrovat:", error);
        });
      }

      const savedTheme = localStorage.getItem("vocab_theme") === "light" ? "light" : "dark";
      document.documentElement.dataset.theme = savedTheme;
      document.documentElement.style.colorScheme = savedTheme;
      setTheme(savedTheme);
      const storedFontScale = Number(localStorage.getItem("vocab_font_scale") || 100);
      const savedFontScale = Number.isFinite(storedFontScale)
        ? Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, Math.round(storedFontScale / FONT_SCALE_STEP) * FONT_SCALE_STEP))
        : 100;
      document.documentElement.style.fontSize = `${savedFontScale}%`;
      setFontScale(savedFontScale);
      setFlipMode(localStorage.getItem("vocab_card_flip_mode") === "hold" ? "hold" : "tap");
      setSupportsVibration(typeof navigator.vibrate === "function");
      const savedHaptics = localStorage.getItem("vocab_haptics_enabled");
      setHapticsEnabled(savedHaptics === null ? true : savedHaptics === "true");
      const storedIntensity = localStorage.getItem("vocab_haptics_intensity") as HapticsIntensity;
      const initialIntensity: HapticsIntensity =
        storedIntensity === "light" || storedIntensity === "medium" || storedIntensity === "strong"
          ? storedIntensity
          : "strong";
      setHapticsIntensity(initialIntensity);
      setDailyReminderTime(localStorage.getItem("vocab_daily_reminder_time") || "20:00");

      const canNotify = "Notification" in window;
      setSupportsNotifications(canNotify);
      if (canNotify) {
        setNotificationPermission(Notification.permission);
        setDailyReminderEnabled(
          localStorage.getItem("vocab_daily_reminder_enabled") === "true" && Notification.permission === "granted"
        );
      }

      window.addEventListener("beforeinstallprompt", (e: any) => {
        e.preventDefault();
        setDeferredPrompt(e);
      });

      const today = getLocalDateKey();
      const savedDate = localStorage.getItem("vocab_last_date");
      const savedStreak = parseInt(localStorage.getItem("vocab_streak") || "1", 10);
      const savedTarget = parseInt(localStorage.getItem("vocab_target") || "10", 10);
      const savedSRS = readStoredJson<SRSRecord[]>("vocab_srs_records_v1", []);
      const savedHistory = readStoredJson<{ [dateKey: string]: number }>("vocab_daily_counts", {});
      const savedQueue = readStoredJson<VocabWord[]>(ACTIVE_QUEUE_STORAGE_KEY, []);

      setDailyTarget(savedTarget);
      setSrsRecords(savedSRS);
      setWeeklyHistory(savedHistory);
      const savedActivity = localStorage.getItem("vocab_review_activity_v1");
      const activityHistory = migrateDailyActivityLog(
        savedActivity ? JSON.parse(savedActivity) : savedHistory,
        savedTarget
      );
      setActivityLog(activityHistory);
      localStorage.setItem("vocab_review_activity_v1", JSON.stringify(activityHistory));

      if (savedDate === today) {
        const todayCount = parseInt(localStorage.getItem("vocab_learned_today") || "0", 10);
        setLearnedToday(todayCount);
        setStreak(savedStreak);
      } else {
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const yDateStr = getLocalDateKey(yesterday);

        if (savedDate === yDateStr) {
          setStreak(savedStreak);
        } else if (savedDate) {
          setStreak(1);
          localStorage.setItem("vocab_streak", "1");
        }
        setLearnedToday(0);
        localStorage.setItem("vocab_learned_today", "0");
        localStorage.setItem("vocab_last_date", today);
      }

      const savedLevel = localStorage.getItem(LEVEL_FILTER_KEY);
      const initialLevel: LevelFilter = savedLevel === "B2" || savedLevel === "C1" ? savedLevel : "mix";
      const initialTopic = localStorage.getItem(TOPIC_FILTER_KEY) || "all";
      setLevelFilter(initialLevel);
      setTopicFilter(initialTopic);

      if (Array.isArray(savedQueue) && savedQueue.length > 0) {
        setWords(savedQueue);
        setCurrentIndex(0);
      } else {
        fetchSmartWordsQueue(savedSRS, initialLevel, initialTopic);
      }
      setHasLoadedPersistence(true);
    }
  }, []);

  useEffect(() => {
    if (!hasLoadedPersistence) return;
    if (words.length > 0) {
      localStorage.setItem(ACTIVE_QUEUE_STORAGE_KEY, JSON.stringify(words.slice(currentIndex)));
    } else if (!isLoading) {
      localStorage.removeItem(ACTIVE_QUEUE_STORAGE_KEY);
    }
  }, [words, currentIndex, isLoading]);

  useEffect(() => {
    if (!dailyReminderEnabled || notificationPermission !== "granted") return;

    let timer: number;
    const scheduleNextReminder = () => {
      const [hours, minutes] = dailyReminderTime.split(":").map(Number);
      const now = new Date();
      const nextReminder = new Date(now);
      nextReminder.setHours(hours, minutes, 0, 0);
      if (nextReminder <= now) nextReminder.setDate(nextReminder.getDate() + 1);

      timer = window.setTimeout(() => {
        if (Notification.permission === "granted") {
          void showDailyReminder().catch((error) => console.warn("Připomínku se nepodařilo zobrazit:", error));
        }
        scheduleNextReminder();
      }, nextReminder.getTime() - now.getTime());
    };

    scheduleNextReminder();
    return () => window.clearTimeout(timer);
  }, [dailyReminderEnabled, dailyReminderTime, notificationPermission]);

  const triggerHaptic = (
    type: "flip" | "hold" | "swipe" | "known" | "repeat" | "sample",
    overrideIntensity?: HapticsIntensity
  ) => {
    if (!hapticsEnabled && !overrideIntensity) return;
    if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
    try {
      const intensity = overrideIntensity || hapticsIntensity;
      const pattern = HAPTIC_PATTERNS[intensity]?.[type] ?? 60;
      navigator.vibrate(pattern);
    } catch {
      // Ignore
    }
  };

  const handleHapticsChange = (enabled: boolean) => {
    setHapticsEnabled(enabled);
    localStorage.setItem("vocab_haptics_enabled", String(enabled));
    if (enabled) {
      triggerHaptic("sample");
    }
  };

  const handleHapticsIntensityChange = (intensity: HapticsIntensity) => {
    setHapticsIntensity(intensity);
    localStorage.setItem("vocab_haptics_intensity", intensity);
    triggerHaptic("sample", intensity);
  };

  const handleReminderToggle = async (enabled: boolean) => {
    if (!enabled) {
      setDailyReminderEnabled(false);
      localStorage.setItem("vocab_daily_reminder_enabled", "false");
      return;
    }

    if (!supportsNotifications) return;
    const permission = Notification.permission === "granted"
      ? "granted"
      : await Notification.requestPermission();
    setNotificationPermission(permission);
    const isEnabled = permission === "granted";
    setDailyReminderEnabled(isEnabled);
    localStorage.setItem("vocab_daily_reminder_enabled", String(isEnabled));
  };

  const handleReminderTimeChange = (time: string) => {
    setDailyReminderTime(time);
    localStorage.setItem("vocab_daily_reminder_time", time);
  };

  const handleReminderTest = () => {
    if (Notification.permission === "granted") {
      void showDailyReminder().catch((error) => console.warn("Test připomínky selhal:", error));
    }
  };

  const handleThemeChange = (nextTheme: "dark" | "light") => {
    setTheme(nextTheme);
    localStorage.setItem("vocab_theme", nextTheme);
    document.documentElement.dataset.theme = nextTheme;
    document.documentElement.style.colorScheme = nextTheme;
  };

  const handleFlipModeChange = (nextMode: "tap" | "hold") => {
    setFlipMode(nextMode);
    localStorage.setItem("vocab_card_flip_mode", nextMode);
  };

  const handleFontScaleChange = (value: number) => {
    setFontScale(value);
    localStorage.setItem("vocab_font_scale", value.toString());
    document.documentElement.style.fontSize = `${value}%`;
  };

  const handleConfirmResetQueue = () => {
    if (typeof window !== "undefined") {
      localStorage.removeItem(ACTIVE_QUEUE_STORAGE_KEY);
    }
    setShowResetModal(false);
    fetchSmartWordsQueue(srsRecords, levelFilter, topicFilter);
  };

  const handleLevelFilterChange = (nextLevel: LevelFilter) => {
    setLevelFilter(nextLevel);
    if (typeof window !== "undefined") {
      localStorage.setItem(LEVEL_FILTER_KEY, nextLevel);
      localStorage.removeItem(ACTIVE_QUEUE_STORAGE_KEY);
    }
    fetchSmartWordsQueue(srsRecords, nextLevel, topicFilter);
  };

  const handleTopicFilterChange = (nextTopic: string) => {
    setTopicFilter(nextTopic);
    if (typeof window !== "undefined") {
      localStorage.setItem(TOPIC_FILTER_KEY, nextTopic);
      localStorage.removeItem(ACTIVE_QUEUE_STORAGE_KEY);
    }
    fetchSmartWordsQueue(srsRecords, levelFilter, nextTopic);
  };

  const handleResetSrsWord = (wordText: string) => {
    const today = getLocalDateKey();
    const updated = srsRecords.map((record) =>
      record.text.toLowerCase() === wordText.toLowerCase()
        ? { ...record, stage: 0, nextReviewDate: today }
        : record
    );
    setSrsRecords(updated);
    localStorage.setItem("vocab_srs_records_v1", JSON.stringify(updated));

    const target = updated.find((r) => r.text.toLowerCase() === wordText.toLowerCase());
    if (target) {
      const alreadyInQueue = words.some((w) => w.text.toLowerCase() === wordText.toLowerCase());
      if (!alreadyInQueue) {
        const queuedWord: VocabWord = {
          id: `srs_${target.text}`,
          text: target.text,
          phonetic: target.phonetic || "",
          czechTranslation: target.czech,
          definition: target.definition || "Opakování podle křivky zapomínání",
          collocations: target.collocations || [],
          examples: target.examples || [],
          level: target.level,
          theme: target.theme || "Slovní zásoba",
          direction: "en-to-cz",
          reviewStage: 0,
        };
        setWords((prev) => [queuedWord, ...prev]);
        setCurrentIndex(0);
      }
    }
  };

  const handleRemoveSrsWord = (wordText: string) => {
    const updated = srsRecords.filter(
      (record) => record.text.toLowerCase() !== wordText.toLowerCase()
    );
    setSrsRecords(updated);
    localStorage.setItem("vocab_srs_records_v1", JSON.stringify(updated));
    setWords((prev) => prev.filter((w) => w.text.toLowerCase() !== wordText.toLowerCase()));
  };

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === "accepted") {
        setDeferredPrompt(null);
      }
    } else {
      setShowInstallModal(true);
    }
  };

  // Smart SRS Queue
  const fetchSmartWordsQueue = async (
    currentSRS = srsRecords,
    activeLevel: LevelFilter = levelFilter,
    activeTopic: string = topicFilter
  ) => {
    setIsLoading(true);
    setLoadError(null);
    setShowAnswer(false);
    setDragOffset({ x: 0, y: 0 });
    setIsFlyingOut(null);

    const today = getLocalDateKey();
    const dueWords: SRSRecord[] = currentSRS.filter((r) => r.nextReviewDate <= today);

    const dueVocabWords: VocabWord[] = dueWords.slice(0, 3).map((r) => ({
      id: `srs_${r.text}`,
      text: r.text,
      phonetic: r.phonetic || "",
      czechTranslation: r.czech,
      definition: r.definition || "Opakování podle křivky zapomínání",
      collocations: r.collocations || [],
      examples: r.examples || [],
      level: r.level,
      theme: r.theme || "Slovní zásoba",
      direction: "en-to-cz" as const,
      reviewStage: r.stage,
    }));

    const neededNewCount = Math.max(3, 6 - dueVocabWords.length);
    const excludeList = currentSRS.map((r) => r.text);
    const prepareQueue = (queue: VocabWord[]) => {
      return queue.map((word) => ({
        ...word,
        direction: "en-to-cz" as const,
      }));
    };

    try {
      const res = await fetch("/api/generateWords", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          count: neededNewCount,
          excludeWords: excludeList,
          levelFilter: activeLevel,
          topicFilter: activeTopic,
        }),
      });
      if (!res.ok) {
        throw new Error(`Server vrátil chybu ${res.status}.`);
      }
      const response: unknown = await res.json();
      if (!Array.isArray(response)) {
        throw new Error("Server neposlal seznam slovíček.");
      }
      const knownWords = new Set(currentSRS.map((record) => record.text.trim().toLowerCase()));
      const newAiWords = response.filter(
        (word): word is VocabWord =>
          typeof word === "object" &&
          word !== null &&
          typeof (word as VocabWord).text === "string" &&
          !knownWords.has((word as VocabWord).text.trim().toLowerCase())
      );
      const shuffledNewWords = [...newAiWords];
      for (let index = shuffledNewWords.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [shuffledNewWords[index], shuffledNewWords[swapIndex]] = [shuffledNewWords[swapIndex], shuffledNewWords[index]];
      }
      const queue = prepareQueue([...dueVocabWords, ...shuffledNewWords]);
      if (queue.length === 0) {
        throw new Error("Nenalezla se žádná nová slovíčka. Zkus to prosím za chvíli znovu.");
      }
      setWords(queue);
      setCurrentIndex(0);
    } catch (e) {
      console.error(e);
      if (dueVocabWords.length > 0) {
        setWords(prepareQueue(dueVocabWords));
        setCurrentIndex(0);
        setLoadError("Nová slovíčka se nepodařilo načíst. Zobrazujeme alespoň výrazy k opakování.");
      } else {
        setWords([]);
        setCurrentIndex(0);
        setLoadError(e instanceof Error ? e.message : "Nová slovíčka se nepodařilo načíst.");
      }
    } finally {
      setIsLoading(false);
    }
  };

  const currentWord = words[currentIndex];
  const currentReviewStage = currentWord?.reviewStage ?? 0;
  const currentPrompt = currentWord?.text;
  const currentAnswer = currentWord?.czechTranslation;

  const handleFlip = () => {
    if (!currentWord || isFlyingOut) return;
    triggerHaptic("flip");
    setShowAnswer((previous) => !previous);
  };

  const recordReviewActivity = () => {
    const today = getLocalDateKey();
    const savedLog = migrateDailyActivityLog(readStoredJson<unknown>("vocab_review_activity_v1", {}), dailyTarget);
    const todayActivity = savedLog[today] || { reviewed: 0, goal: Math.max(1, dailyTarget) };
    const updatedLog = {
      ...savedLog,
      [today]: { ...todayActivity, reviewed: todayActivity.reviewed + 1 },
    };
    localStorage.setItem("vocab_review_activity_v1", JSON.stringify(updatedLog));
    setActivityLog(updatedLog);
  };

  const playAudio = (text: string) => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "en-US";
      u.rate = 0.9;
      setIsPlayingAudio(true);
      u.onend = () => setIsPlayingAudio(false);
      u.onerror = () => setIsPlayingAudio(false);
      window.speechSynthesis.speak(u);
    }
  };

  const handleKnown = () => {
    if (!currentWord || isFlyingOut) return;
    triggerHaptic("known");
    setIsFlyingOut("right");

    setTimeout(() => {
      const today = getLocalDateKey();
      recordReviewActivity();
      const newLearned = learnedToday + 1;
      setLearnedToday(newLearned);
      localStorage.setItem("vocab_learned_today", newLearned.toString());

      const updatedHistory = { ...weeklyHistory, [today]: newLearned };
      setWeeklyHistory(updatedHistory);
      localStorage.setItem("vocab_daily_counts", JSON.stringify(updatedHistory));

      const existingRecord = srsRecords.find((r) => r.text.toLowerCase() === currentWord.text.toLowerCase());
      const nextStage = existingRecord ? Math.min(5, existingRecord.stage + 1) : 1;
      const intervalDays = SRS_INTERVALS_DAYS[nextStage - 1] || 1;
      const nextReviewDate = addDaysToDate(today, intervalDays);

      const updatedRecord: SRSRecord = {
        text: currentWord.text,
        czech: currentWord.czechTranslation,
        level: currentWord.level,
        theme: currentWord.theme,
        phonetic: currentWord.phonetic || existingRecord?.phonetic,
        definition: currentWord.definition || existingRecord?.definition,
        collocations: (currentWord.collocations && currentWord.collocations.length > 0)
          ? currentWord.collocations
          : existingRecord?.collocations || [],
        examples: (currentWord.examples && currentWord.examples.length > 0)
          ? currentWord.examples
          : existingRecord?.examples || [],
        direction: "en-to-cz",
        stage: nextStage,
        nextReviewDate,
        lastReviewDate: today,
        repetitions: (existingRecord?.repetitions || 0) + 1,
      };

      const updatedSRSList = [
        ...srsRecords.filter((r) => r.text.toLowerCase() !== currentWord.text.toLowerCase()),
        updatedRecord,
      ];
      setSrsRecords(updatedSRSList);
      localStorage.setItem("vocab_srs_records_v1", JSON.stringify(updatedSRSList));

      if (newLearned >= dailyTarget && learnedToday < dailyTarget) {
        const newStreak = streak + 1;
        setStreak(newStreak);
        localStorage.setItem("vocab_streak", newStreak.toString());

        playFanfareSound();
        setShowCelebration(true);
      }

      nextCard(true, updatedSRSList);
    }, 220);
  };

  const handleRepeat = () => {
    if (!currentWord || isFlyingOut) return;
    triggerHaptic("repeat");
    setIsFlyingOut("left");

    setTimeout(() => {
      const today = getLocalDateKey();
      recordReviewActivity();
      const existingRecord = srsRecords.find((r) => r.text.toLowerCase() === currentWord.text.toLowerCase());
      const resetStage = 0;
      const nextReviewDate = today;

      const resetRecord: SRSRecord = {
        text: currentWord.text,
        czech: currentWord.czechTranslation,
        level: currentWord.level,
        theme: currentWord.theme,
        phonetic: currentWord.phonetic || existingRecord?.phonetic,
        definition: currentWord.definition || existingRecord?.definition,
        collocations: (currentWord.collocations && currentWord.collocations.length > 0)
          ? currentWord.collocations
          : existingRecord?.collocations || [],
        examples: (currentWord.examples && currentWord.examples.length > 0)
          ? currentWord.examples
          : existingRecord?.examples || [],
        direction: "en-to-cz",
        stage: resetStage,
        nextReviewDate,
        lastReviewDate: today,
        repetitions: (existingRecord?.repetitions || 0) + 1,
      };

      const updatedSRSList = [
        ...srsRecords.filter((r) => r.text.toLowerCase() !== currentWord.text.toLowerCase()),
        resetRecord,
      ];
      setSrsRecords(updatedSRSList);
      localStorage.setItem("vocab_srs_records_v1", JSON.stringify(updatedSRSList));

      setWords((prev) => [
        ...prev.filter((_, i) => i !== currentIndex),
        { ...currentWord, reviewStage: resetStage },
      ]);
      nextCard(false);
    }, 220);
  };

  const nextCard = (advance = true, recordsForNextQueue = srsRecords) => {
    setShowAnswer(false);
    setDragOffset({ x: 0, y: 0 });
    setIsFlyingOut(null);
    if (advance) {
      if (currentIndex + 1 < words.length) {
        setCurrentIndex((i) => i + 1);
      } else {
        fetchSmartWordsQueue(recordsForNextQueue);
      }
    }
  };

  const handleTouchStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!currentWord || isFlyingOut) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest("button, a, input, textarea, select, [data-no-flip]")) {
      return;
    }
    canFlipFromPointerRef.current = Array.from(
      e.currentTarget.querySelectorAll("[data-card-flip-target]")
    ).some((flipTarget) => flipTarget.contains(e.target as Node));
    touchStartRef.current = { x: e.clientX, y: e.clientY };
    swipeDirectionRef.current = "undecided";
    holdTriggeredRef.current = false;
    swipeHapticStateRef.current = "none";
    setIsDragging(true);

    if (flipMode === "hold" && canFlipFromPointerRef.current) {
      holdTimerRef.current = window.setTimeout(() => {
        if (swipeDirectionRef.current !== "undecided") return;
        holdTriggeredRef.current = true;
        triggerHaptic("hold");
        setIsDragging(false);
        handleFlip();
      }, 500);
    }

    if (e.pointerType === "mouse") e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleTouchMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || !currentWord) return;
    const deltaX = e.clientX - touchStartRef.current.x;
    const deltaY = e.clientY - touchStartRef.current.y;

    if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) >= 8 && holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }

    if (swipeDirectionRef.current === "undecided") {
      if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < 8) return;
      swipeDirectionRef.current = Math.abs(deltaX) > Math.abs(deltaY) ? "horizontal" : "vertical";
    }

    if (swipeDirectionRef.current === "vertical") {
      setIsDragging(false);
      setDragOffset({ x: 0, y: 0 });
      return;
    }

    setDragOffset({ x: deltaX, y: 0 });

    const nextSwipeState = deltaX > 75 ? "right" : deltaX < -75 ? "left" : "none";
    if (nextSwipeState !== swipeHapticStateRef.current) {
      swipeHapticStateRef.current = nextSwipeState;
      if (nextSwipeState !== "none") triggerHaptic("swipe");
    }
  };

  const handleTouchEnd = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    const canFlip = canFlipFromPointerRef.current;
    canFlipFromPointerRef.current = false;
    swipeHapticStateRef.current = "none";
    if (holdTriggeredRef.current) {
      holdTriggeredRef.current = false;
      setIsDragging(false);
      return;
    }
    if (!isDragging || !currentWord) return;
    setIsDragging(false);

    const threshold = 75;
    if (dragOffset.x > threshold) {
      handleKnown();
    } else if (dragOffset.x < -threshold) {
      handleRepeat();
    } else if (canFlip && flipMode === "tap" && Math.abs(dragOffset.x) < 8 && Math.abs(dragOffset.y) < 8) {
      handleFlip();
    } else {
      setDragOffset({ x: 0, y: 0 });
    }
  };

  const handleTouchCancel = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    holdTriggeredRef.current = false;
    canFlipFromPointerRef.current = false;
    swipeHapticStateRef.current = "none";
    swipeDirectionRef.current = "vertical";
    setIsDragging(false);
    setDragOffset({ x: 0, y: 0 });
  };

  const get7DayChartData = (): DayData[] => {
    const dayNames = ["NE", "PO", "ÚT", "ST", "ČT", "PÁ", "SO"];
    const result: DayData[] = [];
    const todayStr = getLocalDateKey();

    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateKey = getLocalDateKey(d);
      const dayName = i === 0 ? "Dnes" : dayNames[d.getDay()];
      const count = dateKey === todayStr ? learnedToday : (weeklyHistory[dateKey] || 0);

      result.push({
        dayName,
        dateKey,
        count,
        isToday: i === 0,
      });
    }
    return result;
  };

  const renderCalendar = () => {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const todayNum = now.getDate();

    const shiftedFirstDay = firstDay === 0 ? 6 : firstDay - 1;
    const cells = [];

    for (let i = 0; i < shiftedFirstDay; i++) {
      cells.push(<div key={`empty-${i}`} className="cal-day" style={{ opacity: 0.2 }}></div>);
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const monthStr = (month + 1 < 10 ? "0" : "") + (month + 1);
      const dayStr = (d < 10 ? "0" : "") + d;
      const dateKey = `${year}-${monthStr}-${dayStr}`;
      const activity = activityLog[dateKey] || { reviewed: 0, goal: dailyTarget };
      const isToday = d === todayNum;
      const activityLevel = getActivityLevel(activity.reviewed, activity.goal);

      cells.push(
        <div
          key={dateKey}
          aria-label={`${dateKey}: ${activity.reviewed} z ${activity.goal} kartiček`}
          className={`cal-day activity-${activityLevel} ${isToday ? "today" : ""}`}
          title={`${activity.reviewed} / ${activity.goal} kartiček`}
        >
          <span>{d}</span>
        </div>
      );
    }
    return cells;
  };

  const getRank = (count: number) => {
    if (count >= 100) return { title: "C1 Anglický Expert", icon: "👑", color: "#fbbf24" };
    if (count >= 50) return { title: "B2 Pokročilý Mistr", icon: "🥇", color: "#818cf8" };
    if (count >= 20) return { title: "Aktivní Student", icon: "🥈", color: "#38bdf8" };
    return { title: "Začínající Cestovatel", icon: "🥉", color: "#10b981" };
  };

  const todayStr = getLocalDateKey();
  const dueTodayCount = srsRecords.filter((r) => r.nextReviewDate <= todayStr).length;
  const shortTermCount = srsRecords.filter((r) => r.stage >= 1 && r.stage <= 2).length;
  const mediumTermCount = srsRecords.filter((r) => r.stage >= 3 && r.stage <= 4).length;
  const masteredCount = srsRecords.filter((r) => r.stage >= 5).length;
  const activityDaysCount = Object.values(activityLog).filter((activity) => activity.reviewed > 0).length;

  const activeWordRecord = currentWord
    ? srsRecords.find((r) => r.text.toLowerCase() === currentWord.text.toLowerCase())
    : null;
  const currentStage = activeWordRecord ? activeWordRecord.stage : 0;

  const stageLabels = [
    { label: "Nové slovo", icon: "🌱", color: "#38bdf8" },
    { label: "1. fáze (+1 den)", icon: "🌿", color: "#818cf8" },
    { label: "2. fáze (+3 dny)", icon: "🌳", color: "#a855f7" },
    { label: "3. fáze (+7 dní)", icon: "⭐", color: "#f59e0b" },
    { label: "4. fáze (+14 dní)", icon: "💎", color: "#ec4899" },
    { label: "Trvalá paměť", icon: "🏆", color: "#10b981" },
  ];

  const chartDays = get7DayChartData();
  const maxBarCount = Math.max(dailyTarget, ...chartDays.map((d) => d.count), 1);
  const userRank = getRank(srsRecords.length);

  let cardTransform = "translate3d(0,0,0) rotate(0deg)";
  let cardTransition = isDragging ? "none" : "transform 0.55s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.2s ease";
  let cardOpacity = 1;

  if (isFlyingOut === "right") {
    cardTransform = "translate3d(500px, 0, 0) rotate(25deg)";
    cardOpacity = 0;
  } else if (isFlyingOut === "left") {
    cardTransform = "translate3d(-500px, 0, 0) rotate(-25deg)";
    cardOpacity = 0;
  } else if (isDragging || dragOffset.x !== 0) {
    const rotation = dragOffset.x / 20;
    cardTransform = `translate3d(${dragOffset.x}px, ${dragOffset.y * 0.4}px, 0) rotate(${rotation}deg)`;
  }

  const isSwipingRight = dragOffset.x > 30;
  const isSwipingLeft = dragOffset.x < -30;

  return (
    <>
      <Head>
        <title>BusVocab AI – English Flashcards</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=0, viewport-fit=cover" />
        <link rel="manifest" href="/manifest.json" />
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <meta name="theme-color" content={theme === "light" ? "#f4f7fb" : "#090d16"} />

        <meta name="application-name" content="BusVocab" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="apple-mobile-web-app-title" content="BusVocab" />
        <meta name="mobile-web-app-capable" content="yes" />
        <link rel="apple-touch-icon" href="/icon.svg" />
      </Head>

      <div className="app-shell" data-theme={theme} style={{ display: "flex", flexDirection: "column", height: "100dvh", maxWidth: "480px", margin: "0 auto", width: "100%" }}>
        <header
          style={{
            padding: "12px 16px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            borderBottom: "1px solid rgba(255, 255, 255, 0.05)",
            background: "linear-gradient(135deg, #0d1b2a, #1a2a40)",
            color: "#fbbf24",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontSize: "1.2rem" }}>🚍</span>
            <span style={{ fontWeight: "800", fontSize: "1.05rem", letterSpacing: "-0.02em" }}>BusVocab</span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <div
              onClick={() => setCurrentTab("streak")}
              style={{
                background: "rgba(245, 158, 11, 0.15)",
                border: "1px solid rgba(245, 158, 11, 0.3)",
                color: "#fbbf24",
                padding: "4px 10px",
                borderRadius: "20px",
                fontSize: "0.8rem",
                fontWeight: "700",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: "4px",
              }}
            >
              🔥 {streak}
            </div>
            <button
              onClick={() => setCurrentTab(currentTab === "settings" ? "vocab" : "settings")}
              aria-label="Nastavení"
              title="Nastavení"
              style={{
                width: "36px",
                height: "36px",
                borderRadius: "10px",
                border: "1px solid rgba(255, 255, 255, 0.12)",
                background: currentTab === "settings" ? "rgba(99, 102, 241, 0.2)" : "rgba(255, 255, 255, 0.06)",
                color: currentTab === "settings" ? "#c7d2fe" : "#cbd5e1",
                fontSize: "1.15rem",
                cursor: "pointer",
              }}
            >
              ⚙
            </button>
          </div>
        </header>

        <main style={{ flex: 1, padding: "10px 14px", display: "flex", flexDirection: "column", overflow: "hidden", minHeight: 0 }}>
          {currentTab === "vocab" && (
            <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between", minHeight: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px", gap: "8px" }}>
                <div
                  style={{
                    background: "rgba(99, 102, 241, 0.12)",
                    border: "1px solid rgba(99, 102, 241, 0.25)",
                    padding: "4px 10px",
                    borderRadius: "10px",
                    fontSize: "0.76rem",
                    fontWeight: "700",
                    color: "#a5b4fc",
                    display: "flex",
                    alignItems: "center",
                    gap: "4px",
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  <span>{stageLabels[currentStage]?.icon || "✨"}</span>
                  <span>{currentWord?.theme || stageLabels[currentStage]?.label || "B2 & C1 Mix"}</span>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
                  <div style={{ fontSize: "0.8rem", color: "#94a3b8", fontWeight: "600" }}>
                    Dnes: <strong style={{ color: "#38bdf8" }}>{learnedToday}/{dailyTarget}</strong>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowResetModal(true)}
                    aria-label="Vyčistit a obnovit frontu"
                    title="Vyčistit a obnovit frontu"
                    style={{
                      padding: "4px 8px",
                      borderRadius: "8px",
                      border: "1px solid rgba(255, 255, 255, 0.14)",
                      background: "rgba(255, 255, 255, 0.06)",
                      color: "#cbd5e1",
                      fontSize: "0.74rem",
                      fontWeight: "700",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: "4px",
                    }}
                  >
                    🔄 Fronta
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginBottom: "6px" }}>
                <div style={{ display: "flex", gap: "4px" }} role="group" aria-label="Filtr úrovně">
                  {(["mix", "B2", "C1"] as LevelFilter[]).map((lvl) => {
                    const active = levelFilter === lvl;
                    return (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => handleLevelFilterChange(lvl)}
                        aria-pressed={active}
                        style={{
                          padding: "3px 8px",
                          borderRadius: "8px",
                          border: active ? "1px solid rgba(99, 102, 241, 0.55)" : "1px solid rgba(255, 255, 255, 0.1)",
                          background: active ? "rgba(99, 102, 241, 0.22)" : "rgba(255, 255, 255, 0.04)",
                          color: active ? "#c7d2fe" : "#94a3b8",
                          fontSize: "0.72rem",
                          fontWeight: "700",
                          cursor: "pointer",
                        }}
                      >
                        {lvl === "mix" ? "Mix" : lvl}
                      </button>
                    );
                  })}
                </div>

                <select
                  aria-label="Zaměření tématu"
                  value={topicFilter}
                  onChange={(e) => handleTopicFilterChange(e.target.value)}
                  style={{
                    flex: 1,
                    maxWidth: "190px",
                    padding: "4px 8px",
                    borderRadius: "8px",
                    border: "1px solid rgba(255, 255, 255, 0.12)",
                    background: "rgba(15, 23, 42, 0.85)",
                    color: "#cbd5e1",
                    fontSize: "0.72rem",
                    fontWeight: "600",
                    cursor: "pointer",
                  }}
                >
                  {TOPIC_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div
                style={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "stretch",
                  justifyContent: "center",
                  position: "relative",
                  touchAction: "pan-y",
                  minHeight: 0,
                  margin: "4px 0 12px 0",
                }}
              >
                {isLoading ? (
                  <div style={{ textAlign: "center", padding: "20px" }}>
                    <div style={{ fontSize: "2rem", marginBottom: "8px" }}>🧠⚡</div>
                    <div style={{ fontWeight: "700", color: "#cbd5e1", fontSize: "0.95rem" }}>Křivka zapomínání počítá...</div>
                    <div style={{ fontSize: "0.75rem", color: "#64748b", marginTop: "4px" }}>Příprava slov k zopakování a nových výrazů</div>
                  </div>
                ) : !currentWord ? (
                  <div className="glass-panel" style={{ padding: "24px", textAlign: "center", width: "100%" }}>
                    <div style={{ fontSize: "2rem", marginBottom: "8px" }}>{loadError ? "⚠️" : "🎉"}</div>
                    <div style={{ fontWeight: "800", fontSize: "1.1rem", marginBottom: "6px" }}>
                      {loadError ? "Slovíčka se nepodařilo načíst" : "Všechna slova pro dnešek hotova!"}
                    </div>
                    <p style={{ fontSize: "0.82rem", color: "#94a3b8", marginBottom: "16px" }}>
                      {loadError || "Paměťové intervaly jsou nastaveny."}
                    </p>
                    <button onClick={() => fetchSmartWordsQueue()} className="btn-primary" style={{ padding: "10px 20px", fontSize: "0.88rem" }}>
                      ↻ Načíst nová slovíčka
                    </button>
                  </div>
                ) : (
                  <div
                    onPointerDown={handleTouchStart}
                    onPointerMove={handleTouchMove}
                    onPointerUp={handleTouchEnd}
                    onPointerCancel={handleTouchCancel}
                    className="glass-panel"
                    style={{
                      width: "100%",
                      flex: "1 1 auto",
                      height: "100%",
                      minHeight: 0,
                      padding: 0,
                      display: "block",
                      border: showAnswer ? "1px solid rgba(99, 102, 241, 0.4)" : "1px solid rgba(255, 255, 255, 0.1)",
                      borderRadius: "24px",
                      boxShadow: "0 10px 30px rgba(0, 0, 0, 0.25)",
                      cursor: "grab",
                      perspective: "1200px",
                      transform: cardTransform,
                      transition: cardTransition,
                      opacity: cardOpacity,
                      position: "relative",
                      userSelect: "none",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      className="review-card-flipper"
                      style={{ transform: `rotateY(${showAnswer ? 180 : 0}deg)` }}
                    >
                      <div
                        className="review-card-face review-card-front"
                        style={{ zIndex: showAnswer ? 0 : 1 }}
                      >
                      {isSwipingRight && (
                        <div
                          style={{
                            position: "absolute",
                            top: "14px",
                            left: "14px",
                            background: "rgba(16, 185, 129, 0.9)",
                            color: "white",
                            fontWeight: "800",
                            padding: "4px 10px",
                            borderRadius: "8px",
                            fontSize: "0.85rem",
                            letterSpacing: "0.05em",
                            boxShadow: "0 4px 12px rgba(16, 185, 129, 0.4)",
                            zIndex: 10,
                          }}
                        >
                          ✅ UMÍM
                        </div>
                      )}
                      {isSwipingLeft && (
                        <div
                          style={{
                            position: "absolute",
                            top: "14px",
                            right: "14px",
                            background: "rgba(245, 158, 11, 0.9)",
                            color: "white",
                            fontWeight: "800",
                            padding: "4px 10px",
                            borderRadius: "8px",
                            fontSize: "0.85rem",
                            letterSpacing: "0.05em",
                            boxShadow: "0 4px 12px rgba(245, 158, 11, 0.4)",
                            zIndex: 10,
                          }}
                        >
                          🔄 ZOPAKOVAT
                        </div>
                      )}

                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", flexShrink: 0 }}>
                        <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                          <span
                            style={{
                              fontSize: "0.78rem",
                              fontWeight: "800",
                              padding: "4px 10px",
                              borderRadius: "8px",
                              background: currentWord.level === "C1" ? "rgba(245, 158, 11, 0.2)" : "rgba(99, 102, 241, 0.2)",
                              color: currentWord.level === "C1" ? "#fbbf24" : "#818cf8",
                            }}
                          >
                            {currentWord.level}
                          </span>

                          <span
                            style={{
                              fontSize: "0.74rem",
                              fontWeight: "700",
                              padding: "4px 9px",
                              borderRadius: "8px",
                              background: "rgba(255, 255, 255, 0.06)",
                              color: stageLabels[currentStage]?.color || "#94a3b8",
                            }}
                          >
                            {stageLabels[currentStage]?.icon} {stageLabels[currentStage]?.label}
                          </span>
                        </div>

                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            playAudio(currentWord.text);
                          }}
                          aria-label="Poslechnout výslovnost"
                          title="Poslechnout výslovnost"
                          style={{
                            background: "rgba(255, 255, 255, 0.08)",
                            border: "none",
                            borderRadius: "50%",
                            width: "40px",
                            height: "40px",
                            fontSize: "1.15rem",
                            cursor: "pointer",
                            color: isPlayingAudio ? "#818cf8" : "#ffffff",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            transition: "all 0.15s ease",
                          }}
                        >
                          🔊
                        </button>
                      </div>

                      <div
                        className="review-stage-content review-recall"
                        data-card-flip-target=""
                        role="button"
                        tabIndex={showAnswer ? -1 : 0}
                        aria-hidden={showAnswer}
                        aria-label={showAnswer ? "Skrýt odpověď" : "Odhalit odpověď"}
                        aria-expanded={showAnswer}
                        onKeyDown={(event) => {
                          if ((event.target as HTMLElement | null)?.closest("button, a, input, textarea, select, [data-no-flip]")) {
                            return;
                          }
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            handleFlip();
                          }
                        }}
                      >
                        <h2 className="review-front-word">{currentPrompt}</h2>
                        {currentWord.phonetic && (
                          <div className="review-phonetic">{currentWord.phonetic}</div>
                        )}
                        <span className="review-flip-hint">
                          {flipMode === "tap" ? "Klepnutím odhalíš odpověď" : "Podržením na 0,5 sekundy odhalíš odpověď"}
                        </span>
                      </div>

                      <div style={{ textAlign: "center", fontSize: "0.72rem", color: "#64748b", marginTop: "4px", flexShrink: 0 }}>
                        Karta {currentIndex + 1} z {words.length} • Ebbinghaus SRS Algoritmus
                      </div>
                    </div>

                      <div
                        className="review-card-face review-card-back"
                        style={{ zIndex: showAnswer ? 1 : 0 }}
                        data-card-flip-target=""
                        role="button"
                        tabIndex={showAnswer ? 0 : -1}
                        aria-hidden={!showAnswer}
                        aria-label="Skrýt odpověď"
                        onKeyDown={(event) => {
                          if ((event.target as HTMLElement | null)?.closest("button, a, input, textarea, select, [data-no-flip]")) {
                            return;
                          }
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            handleFlip();
                          }
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", flexShrink: 0, marginBottom: "8px" }}>
                          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                            <span className="review-step-label">ODPOVĚĎ</span>
                            <span
                              style={{
                                fontSize: "0.78rem",
                                fontWeight: "800",
                                padding: "4px 10px",
                                borderRadius: "8px",
                                background: currentWord.level === "C1" ? "rgba(245, 158, 11, 0.2)" : "rgba(99, 102, 241, 0.2)",
                                color: currentWord.level === "C1" ? "#fbbf24" : "#818cf8",
                              }}
                            >
                              {currentWord.level}
                            </span>
                          </div>
                          <button
                            type="button"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              playAudio(currentWord.text);
                            }}
                            aria-label="Poslechnout výslovnost"
                            title="Poslechnout výslovnost"
                            style={{
                              background: "rgba(255, 255, 255, 0.08)",
                              border: "none",
                              borderRadius: "50%",
                              width: "40px",
                              height: "40px",
                              fontSize: "1.15rem",
                              cursor: "pointer",
                              color: isPlayingAudio ? "#818cf8" : "#ffffff",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              transition: "all 0.15s ease",
                            }}
                          >
                            🔊
                          </button>
                        </div>

                        <div className="review-back-header">
                          <div className="review-back-en-word">
                            {currentWord.text}
                          </div>
                          {currentWord.phonetic && (
                            <div className="review-phonetic">{currentWord.phonetic}</div>
                          )}
                          <div className="review-back-cz-highlight">
                            {currentAnswer}
                          </div>
                        </div>

                        <div className="review-back-divider" />

                        <div className="review-back-section">
                          <span className="review-back-section-label">Definice</span>
                          <div className="review-back-definition">
                            {currentWord.definition || (
                              <span style={{ fontSize: "0.78rem", color: "#64748b", fontStyle: "italic" }}>
                                Definice pro toto slovo není k dispozici.
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="review-back-section">
                          <span className="review-back-section-label">Typická spojení</span>
                          <div className="review-back-collocations">
                            {currentWord.collocations && currentWord.collocations.length > 0 ? (
                              currentWord.collocations.map((collocation) => (
                                <span key={collocation}>🔗 {collocation}</span>
                              ))
                            ) : (
                              <span style={{ fontSize: "0.78rem", color: "#64748b", fontStyle: "italic" }}>
                                Pro toto slovo nejsou k dispozici žádná typická spojení.
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="review-back-section">
                          <span className="review-back-section-label">Příklady</span>
                          <div className="review-back-examples">
                            {currentWord.examples && currentWord.examples.length > 0 ? (
                              currentWord.examples.map((example, idx) => (
                                <div key={idx} className="review-back-example-row">
                                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "8px" }}>
                                    <p className="review-back-example-en" style={{ flex: 1 }}>{example.en}</p>
                                    {example.en && (
                                      <button
                                        type="button"
                                        onPointerDown={(e) => e.stopPropagation()}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          playAudio(example.en);
                                        }}
                                        aria-label="Poslechnout příkladovou větu"
                                        title="Poslechnout větu"
                                        style={{
                                          background: "rgba(255, 255, 255, 0.08)",
                                          border: "none",
                                          borderRadius: "50%",
                                          width: "30px",
                                          height: "30px",
                                          fontSize: "0.9rem",
                                          cursor: "pointer",
                                          color: isPlayingAudio ? "#818cf8" : "#cbd5e1",
                                          display: "flex",
                                          alignItems: "center",
                                          justifyContent: "center",
                                          flexShrink: 0,
                                        }}
                                      >
                                        🔊
                                      </button>
                                    )}
                                  </div>
                                  {example.cz && <p className="review-back-example-cz">{example.cz}</p>}
                                </div>
                              ))
                            ) : (
                              <span style={{ fontSize: "0.78rem", color: "#64748b", fontStyle: "italic" }}>
                                Příklady použití nejsou k dispozici.
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="review-actions">
                <button
                  className="btn-repeat"
                  disabled={!currentWord || isLoading || isFlyingOut !== null}
                  onClick={handleRepeat}
                  type="button"
                >
                  👈 Zopakovat
                </button>
                <button
                  className="btn-know"
                  disabled={!currentWord || isLoading || isFlyingOut !== null}
                  onClick={handleKnown}
                  type="button"
                >
                  ✅ Umím to
                </button>
              </div>
            </div>
          )}

          {currentTab === "settings" && (
            <div className="settings-view no-scrollbar">
              <div className="settings-heading">
                <div>
                  <h1>Nastavení</h1>
                  <p>Uprav si aplikaci podle sebe.</p>
                </div>
              </div>

              <section className="settings-group" aria-labelledby="settings-app-title">
                <h2 className="settings-group-title" id="settings-app-title">Aplikace</h2>
                <div className="settings-row">
                  <div className="settings-copy">
                    <div className="settings-label">Instalace aplikace</div>
                    <p className="settings-description">
                      {isStandalone ? "BusVocab už máš nainstalovaný." : "Přidej si BusVocab na plochu zařízení."}
                    </p>
                  </div>
                  {isStandalone ? (
                    <span className="settings-status">Nainstalováno</span>
                  ) : (
                    <button className="btn-primary settings-install-button" onClick={handleInstallClick}>
                      📲 Nainstalovat
                    </button>
                  )}
                </div>
              </section>

              <section className="settings-group" aria-labelledby="settings-appearance-title">
                <h2 className="settings-group-title" id="settings-appearance-title">Vzhled a ovládání</h2>
                <div className="settings-row">
                  <div className="settings-copy">
                    <div className="settings-label">Barevný režim</div>
                    <p className="settings-description">Vyber světlý nebo tmavý vzhled.</p>
                  </div>
                  <div className="settings-segmented" role="group" aria-label="Barevný režim">
                    <button type="button" aria-pressed={theme === "light"} onClick={() => handleThemeChange("light")}>Světlý</button>
                    <button type="button" aria-pressed={theme === "dark"} onClick={() => handleThemeChange("dark")}>Tmavý</button>
                  </div>
                </div>
                <div className="settings-row settings-row-font-size">
                  <div className="settings-copy">
                    <label className="settings-label" htmlFor="font-scale">Velikost písma</label>
                    <p className="settings-description" id="font-scale-description">
                      Přizpůsob velikost textu. Rozložení se upraví podle velikosti obrazovky.
                    </p>
                  </div>
                  <div className="settings-range-control">
                    <input
                      aria-describedby="font-scale-description"
                      aria-label="Velikost písma"
                      id="font-scale"
                      max={FONT_SCALE_MAX}
                      min={FONT_SCALE_MIN}
                      onChange={(event) => handleFontScaleChange(Number(event.target.value))}
                      step={FONT_SCALE_STEP}
                      type="range"
                      value={fontScale}
                    />
                    <output aria-live="polite" htmlFor="font-scale">{fontScale}%</output>
                  </div>
                </div>
                <div className="settings-row">
                  <div className="settings-copy">
                    <div className="settings-label">Otočení kartičky</div>
                    <p className="settings-description">
                      {flipMode === "tap" ? "Otočí se krátkým klepnutím." : "Otočí se podržením na 0,5 sekundy."}
                    </p>
                  </div>
                  <div className="settings-segmented" role="group" aria-label="Způsob otočení kartičky">
                    <button type="button" aria-pressed={flipMode === "tap"} onClick={() => handleFlipModeChange("tap")}>Klepnutí</button>
                    <button type="button" aria-pressed={flipMode === "hold"} onClick={() => handleFlipModeChange("hold")}>Podržení</button>
                  </div>
                </div>
              </section>

              <section className="settings-group" aria-labelledby="settings-practice-title">
                <h2 className="settings-group-title" id="settings-practice-title">Procvičování a haptika</h2>
                <div className="settings-row">
                  <div className="settings-copy">
                    <label className="settings-label" htmlFor="haptics-toggle">Haptická odezva</label>
                    <p className="settings-description">
                      {supportsVibration ? "Zavibrování při ovládání a hodnocení kartiček." : "Toto zařízení vibrace nepodporuje."}
                    </p>
                  </div>
                  <input
                    className="settings-checkbox"
                    id="haptics-toggle"
                    type="checkbox"
                    checked={hapticsEnabled}
                    disabled={!supportsVibration}
                    onChange={(event) => handleHapticsChange(event.target.checked)}
                  />
                </div>
                {supportsVibration && (
                  <div className="settings-row" style={{ opacity: hapticsEnabled ? 1 : 0.45 }}>
                    <div className="settings-copy">
                      <div className="settings-label">Síla vibrací</div>
                      <p className="settings-description">
                        Vyber sílu haptiky (při změně se přehraje ukázka).
                      </p>
                    </div>
                    <div className="settings-segmented" role="group" aria-label="Síla vibrací">
                      <button
                        type="button"
                        disabled={!hapticsEnabled}
                        aria-pressed={hapticsIntensity === "light"}
                        onClick={() => handleHapticsIntensityChange("light")}
                      >
                        Jemná
                      </button>
                      <button
                        type="button"
                        disabled={!hapticsEnabled}
                        aria-pressed={hapticsIntensity === "medium"}
                        onClick={() => handleHapticsIntensityChange("medium")}
                      >
                        Střední
                      </button>
                      <button
                        type="button"
                        disabled={!hapticsEnabled}
                        aria-pressed={hapticsIntensity === "strong"}
                        onClick={() => handleHapticsIntensityChange("strong")}
                      >
                        Silná
                      </button>
                    </div>
                  </div>
                )}
              </section>

              <section className="settings-group" aria-labelledby="settings-reminders-title">
                <h2 className="settings-group-title" id="settings-reminders-title">Připomínky</h2>
                <div className="settings-row">
                  <div className="settings-copy">
                    <label className="settings-label" htmlFor="daily-reminder-toggle">Denní připomínka</label>
                    <p className="settings-description">Upozornění na krátké procvičování slovíček.</p>
                  </div>
                  <input
                    className="settings-checkbox"
                    id="daily-reminder-toggle"
                    type="checkbox"
                    checked={dailyReminderEnabled}
                    disabled={!supportsNotifications}
                    onChange={(event) => void handleReminderToggle(event.target.checked)}
                  />
                </div>

                {dailyReminderEnabled && (
                  <>
                    <div className="settings-row">
                      <label className="settings-label" htmlFor="daily-reminder-time">Čas upozornění</label>
                      <input
                        className="settings-time-input"
                        id="daily-reminder-time"
                        type="time"
                        value={dailyReminderTime}
                        onChange={(event) => handleReminderTimeChange(event.target.value)}
                      />
                    </div>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={handleReminderTest}
                      style={{ alignSelf: "flex-start", padding: "8px 12px", fontSize: "0.82rem" }}
                    >
                      🔔 Otestovat upozornění
                    </button>
                  </>
                )}

                <p className="settings-note">
                  {!supportsNotifications
                    ? "Notifikace tento prohlížeč nepodporuje."
                    : notificationPermission === "denied"
                    ? "Notifikace jsou zablokované v nastavení prohlížeče."
                    : "Připomínka je připravená v aplikaci. Upozornění po úplném zavření vyžaduje zapnutý push server."}
                </p>
              </section>

              <section
                className="settings-group"
                aria-labelledby="settings-danger-title"
                style={{
                  marginTop: "24px",
                  border: "1px solid rgba(239, 68, 68, 0.3)",
                  background: "rgba(239, 68, 68, 0.05)",
                  borderRadius: "16px",
                  padding: "16px",
                }}
              >
                <h2 className="settings-group-title" id="settings-danger-title" style={{ color: "#fca5a5" }}>
                  ⚠️ Nebezpečná zóna
                </h2>
                <div className="settings-row" style={{ borderBottom: "none", paddingBottom: 0 }}>
                  <div className="settings-copy">
                    <div className="settings-label" style={{ color: "#f87171", fontWeight: "700" }}>
                      Vyčistit dočasnou frontu
                    </div>
                    <p className="settings-description" style={{ color: "#94a3b8" }}>
                      Zahodí neprohlédnuté karty na obrazovce a stáhne nová slovíčka.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowResetModal(true)}
                    style={{
                      padding: "8px 14px",
                      fontSize: "0.82rem",
                      borderRadius: "10px",
                      background: "rgba(239, 68, 68, 0.2)",
                      border: "1px solid rgba(239, 68, 68, 0.45)",
                      color: "#fca5a5",
                      fontWeight: "700",
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                      boxShadow: "0 2px 8px rgba(239, 68, 68, 0.2)",
                    }}
                  >
                    🗑️ Vyčistit frontu
                  </button>
                </div>
              </section>
            </div>
          )}

          {currentTab === "streak" && (
            <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
              <div
                className="glass-panel"
                style={{
                  padding: "18px",
                  textAlign: "center",
                  background: "linear-gradient(135deg, rgba(245, 158, 11, 0.12), rgba(18, 24, 38, 0.9))",
                  border: "1px solid rgba(245, 158, 11, 0.25)",
                }}
              >
                <div style={{ fontSize: "2.6rem", marginBottom: "2px" }}>🔥</div>
                <div style={{ fontSize: "1.8rem", fontWeight: "800", color: "#fbbf24" }}>
                  {streak} {streak === 1 ? "den" : streak < 5 ? "dny" : "dní"} v řadě
                </div>
                <p style={{ fontSize: "0.82rem", color: "#94a3b8", marginTop: "2px" }}>
                  Každodenní 5minutové procvičování zabraňuje zapomínání.
                </p>
              </div>

              <div className="glass-panel" style={{ padding: "16px", marginTop: "10px", flex: 1, display: "flex", flexDirection: "column", justifyContent: "center" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
                  <span style={{ fontSize: "0.85rem", fontWeight: "700", color: "#f8fafc" }}>
                    📅 Aktivita tento měsíc
                  </span>
                  <span style={{ fontSize: "0.75rem", color: "#64748b" }}>
                    Aktivní dny: <strong style={{ color: "#fbbf24" }}>{activityDaysCount}</strong>
                  </span>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: "6px", textAlign: "center", fontSize: "0.68rem", color: "#64748b", fontWeight: "700", marginBottom: "4px" }}>
                  <span>PO</span><span>ÚT</span><span>ST</span><span>ČT</span><span>PÁ</span><span>SO</span><span>NE</span>
                </div>

                <div className="calendar-grid">
                  {renderCalendar()}
                </div>
                <div className="heatmap-legend" aria-label="Plnění denního cíle: méně než 25 %, 25 až 49 %, 50 až 99 %, 100 % nebo více">
                  <span>0 %</span>
                  <span className="heatmap-swatch activity-0" />
                  <span className="heatmap-swatch activity-1" />
                  <span className="heatmap-swatch activity-2" />
                  <span className="heatmap-swatch activity-3" />
                  <span className="heatmap-swatch activity-4" />
                  <span>100 % +</span>
                </div>
              </div>
            </div>
          )}

          {currentTab === "progress" && (
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "10px", overflow: "hidden" }}>
              <div
                className="glass-panel"
                style={{
                  padding: "12px 16px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  background: "linear-gradient(135deg, rgba(99, 102, 241, 0.15), rgba(18, 24, 38, 0.8))",
                  border: "1px solid rgba(99, 102, 241, 0.3)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <span style={{ fontSize: "1.6rem" }}>{userRank.icon}</span>
                  <div>
                    <div style={{ fontSize: "0.72rem", color: "#94a3b8", fontWeight: "600", textTransform: "uppercase" }}>Tvoje Úroveň</div>
                    <div style={{ fontSize: "0.95rem", fontWeight: "800", color: userRank.color }}>{userRank.title}</div>
                  </div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: "1.1rem", fontWeight: "800", color: "#ffffff" }}>{srsRecords.length}</div>
                  <div style={{ fontSize: "0.68rem", color: "#94a3b8" }}>v SRS systému</div>
                </div>
              </div>

              <div className="glass-panel" style={{ padding: "12px 14px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <span style={{ fontSize: "0.9rem" }}>🧠</span>
                    <span style={{ fontSize: "0.82rem", fontWeight: "700", color: "#f8fafc" }}>Křivka zapomínání (SRS)</span>
                  </div>
                  <span style={{ fontSize: "0.7rem", color: "#38bdf8", fontWeight: "700" }}>
                    Dnes k zopakov.: {dueTodayCount}
                  </span>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "6px", textAlign: "center" }}>
                  <div style={{ background: "rgba(255, 255, 255, 0.04)", padding: "8px 4px", borderRadius: "10px", border: dueTodayCount > 0 ? "1px solid rgba(245, 158, 11, 0.4)" : "1px solid rgba(255, 255, 255, 0.06)" }}>
                    <div style={{ fontSize: "1rem", fontWeight: "800", color: dueTodayCount > 0 ? "#fbbf24" : "#94a3b8" }}>{dueTodayCount}</div>
                    <div style={{ fontSize: "0.62rem", color: "#94a3b8", marginTop: "2px" }}>⏰ K revizi</div>
                  </div>

                  <div style={{ background: "rgba(255, 255, 255, 0.04)", padding: "8px 4px", borderRadius: "10px", border: "1px solid rgba(255, 255, 255, 0.06)" }}>
                    <div style={{ fontSize: "1rem", fontWeight: "800", color: "#818cf8" }}>{shortTermCount}</div>
                    <div style={{ fontSize: "0.62rem", color: "#94a3b8", marginTop: "2px" }}>🌱 1–3 dny</div>
                  </div>

                  <div style={{ background: "rgba(255, 255, 255, 0.04)", padding: "8px 4px", borderRadius: "10px", border: "1px solid rgba(255, 255, 255, 0.06)" }}>
                    <div style={{ fontSize: "1rem", fontWeight: "800", color: "#f59e0b" }}>{mediumTermCount}</div>
                    <div style={{ fontSize: "0.62rem", color: "#94a3b8", marginTop: "2px" }}>🌿 7–14 dní</div>
                  </div>

                  <div style={{ background: "rgba(255, 255, 255, 0.04)", padding: "8px 4px", borderRadius: "10px", border: "1px solid rgba(255, 255, 255, 0.06)" }}>
                    <div style={{ fontSize: "1rem", fontWeight: "800", color: "#10b981" }}>{masteredCount}</div>
                    <div style={{ fontSize: "0.62rem", color: "#94a3b8", marginTop: "2px" }}>🏆 Trvalá</div>
                  </div>
                </div>
              </div>

              <div className="glass-panel" style={{ padding: "12px 14px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                  <span style={{ fontSize: "0.8rem", fontWeight: "700", color: "#f8fafc" }}>📈 Aktivita za 7 dní</span>
                  <span style={{ fontSize: "0.7rem", color: "#38bdf8", fontWeight: "700" }}>Cíl: {dailyTarget} slov/den</span>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: "6px", alignItems: "flex-end", height: "65px" }}>
                  {chartDays.map((d, i) => {
                    const heightPercent = Math.max(12, Math.min(100, Math.round((d.count / maxBarCount) * 100)));
                    const isSuccess = d.count >= dailyTarget;

                    return (
                      <div key={i} style={{ display: "flex", flexDirection: "column", alignItems: "center", height: "100%", justifyContent: "flex-end" }}>
                        <span style={{ fontSize: "0.62rem", fontWeight: "700", color: d.count > 0 ? (isSuccess ? "#10b981" : "#818cf8") : "#475569", marginBottom: "3px" }}>
                          {d.count > 0 ? d.count : "0"}
                        </span>
                        <div
                          style={{
                            width: "100%",
                            height: `${heightPercent}%`,
                            borderRadius: "5px",
                            background: d.count === 0
                              ? "rgba(255, 255, 255, 0.05)"
                              : d.isToday
                              ? "linear-gradient(180deg, #38bdf8, #6366f1)"
                              : isSuccess
                              ? "linear-gradient(180deg, #10b981, #059669)"
                              : "linear-gradient(180deg, #818cf8, #4f46e5)",
                            transition: "height 0.4s ease",
                          }}
                        />
                        <span style={{ fontSize: "0.65rem", marginTop: "4px", fontWeight: d.isToday ? "800" : "600", color: d.isToday ? "#38bdf8" : "#64748b" }}>
                          {d.dayName}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="glass-panel no-scrollbar" style={{ flex: 1, padding: "10px 12px", overflowY: "auto", minHeight: "60px" }}>
                <div style={{ fontSize: "0.72rem", fontWeight: "700", marginBottom: "6px", color: "#94a3b8" }}>
                  SLOVNÍK & PAMĚŤOVÉ FÁZE ({srsRecords.length})
                </div>
                {srsRecords.length === 0 ? (
                  <div style={{ textAlign: "center", color: "#64748b", fontSize: "0.78rem", padding: "10px" }}>
                    Zatím jsi nezačal procvičovat.
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    {srsRecords.slice().reverse().map((item) => (
                      <div
                        key={item.text}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "8px",
                          padding: "5px 8px",
                          background: "rgba(255, 255, 255, 0.03)",
                          borderRadius: "8px",
                          fontSize: "0.76rem",
                        }}
                      >
                        <div style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          <strong style={{ color: "#ffffff" }}>{item.text}</strong>
                          <span style={{ color: "#64748b", marginLeft: "6px" }}>• {item.czech}</span>
                        </div>
                        <div style={{ display: "flex", gap: "6px", alignItems: "center", flexShrink: 0 }}>
                          <span style={{ fontSize: "0.62rem", color: stageLabels[item.stage]?.color || "#94a3b8", fontWeight: "700" }}>
                            {stageLabels[item.stage]?.icon} Fáze {item.stage}
                          </span>
                          <span style={{ fontSize: "0.62rem", fontWeight: "700", color: item.level === "C1" ? "#fbbf24" : "#818cf8" }}>
                            {item.level}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleResetSrsWord(item.text)}
                            aria-label={`Vrátit slovo ${item.text} k opakování`}
                            title="Vrátit k opakování"
                            style={{
                              background: "rgba(245, 158, 11, 0.14)",
                              border: "1px solid rgba(245, 158, 11, 0.3)",
                              borderRadius: "6px",
                              padding: "2px 6px",
                              fontSize: "0.68rem",
                              color: "#fbbf24",
                              cursor: "pointer",
                            }}
                          >
                            🔄
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveSrsWord(item.text)}
                            aria-label={`Vyřadit slovo ${item.text}`}
                            title="Vyřadit ze slovníku"
                            style={{
                              background: "rgba(239, 68, 68, 0.14)",
                              border: "1px solid rgba(239, 68, 68, 0.3)",
                              borderRadius: "6px",
                              padding: "2px 6px",
                              fontSize: "0.68rem",
                              color: "#fca5a5",
                              cursor: "pointer",
                            }}
                          >
                            🗑️
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </main>

        <nav
          style={{
            height: "64px",
            background: "rgba(10, 14, 24, 0.95)",
            backdropFilter: "blur(20px)",
            borderTop: "1px solid rgba(255, 255, 255, 0.08)",
            display: "grid",
            gridTemplateColumns: "1fr 1fr 1fr",
            padding: "4px 8px",
          }}
        >
          <button
            onClick={() => setCurrentTab("vocab")}
            className={`tab-btn ${currentTab === "vocab" ? "active" : ""}`}
          >
            <span className="tab-icon">📚</span>
            <span>Slovíčka</span>
          </button>

          <button
            onClick={() => setCurrentTab("streak")}
            className={`tab-btn ${currentTab === "streak" ? "active" : ""}`}
          >
            <span className="tab-icon">🔥</span>
            <span>Streak</span>
          </button>

          <button
            onClick={() => setCurrentTab("progress")}
            className={`tab-btn ${currentTab === "progress" ? "active" : ""}`}
          >
            <span className="tab-icon">📊</span>
            <span>Progres</span>
          </button>
        </nav>

        {showCelebration && (
          <div
            onClick={() => setShowCelebration(false)}
            style={{
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              background: "rgba(0, 0, 0, 0.82)",
              backdropFilter: "blur(12px)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "20px",
              zIndex: 200,
              animation: "fadeIn 0.3s ease",
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="glass-panel"
              style={{
                maxWidth: "360px",
                width: "100%",
                padding: "28px 20px",
                textAlign: "center",
                background: "linear-gradient(135deg, rgba(245, 158, 11, 0.25), rgba(18, 24, 38, 0.95))",
                border: "2px solid rgba(245, 158, 11, 0.6)",
                boxShadow: "0 0 50px rgba(245, 158, 11, 0.4)",
                position: "relative",
                overflow: "hidden",
              }}
            >
              <div style={{ position: "absolute", top: "10px", left: "15px", fontSize: "1.4rem" }}>🎉</div>
              <div style={{ position: "absolute", top: "15px", right: "20px", fontSize: "1.4rem" }}>✨</div>
              <div style={{ position: "absolute", bottom: "20px", left: "20px", fontSize: "1.2rem" }}>🎊</div>
              <div style={{ position: "absolute", bottom: "25px", right: "15px", fontSize: "1.2rem" }}>⭐</div>

              <div style={{ fontSize: "3.5rem", marginBottom: "4px", filter: "drop-shadow(0 0 15px rgba(245, 158, 11, 0.6))" }}>
                🔥
              </div>

              <h2 style={{ fontSize: "1.6rem", fontWeight: "900", color: "#fbbf24", marginBottom: "6px", letterSpacing: "-0.02em" }}>
                DENNÍ STREAK SPLNĚN!
              </h2>

              <div style={{ fontSize: "1.1rem", fontWeight: "800", color: "#ffffff", marginBottom: "10px" }}>
                Tvůj streak je teď <span style={{ color: "#fbbf24", fontSize: "1.3rem" }}>{streak} {streak === 1 ? "den" : streak < 5 ? "dny" : "dní"}</span> v řadě!
              </div>

              <p style={{ fontSize: "0.85rem", color: "#cbd5e1", lineHeight: "1.5", marginBottom: "22px" }}>
                Skvělá práce v autobuse! 🚍 Dnešní cíl {dailyTarget} slovíček máš úspěšně v kapse.
              </p>

              <button
                onClick={() => setShowCelebration(false)}
                className="btn-primary"
                style={{
                  width: "100%",
                  padding: "13px",
                  fontSize: "0.95rem",
                  fontWeight: "800",
                  background: "linear-gradient(135deg, #f59e0b, #d97706)",
                  boxShadow: "0 4px 20px rgba(245, 158, 11, 0.4)",
                }}
              >
                Paráda, pokračovat! 🚀
              </button>
            </div>
          </div>
        )}

        {showResetModal && (
          <div
            onClick={() => setShowResetModal(false)}
            style={{
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              background: "rgba(0, 0, 0, 0.82)",
              backdropFilter: "blur(12px)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "20px",
              zIndex: 200,
              animation: "fadeIn 0.25s ease",
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="glass-panel"
              style={{
                maxWidth: "360px",
                width: "100%",
                padding: "24px 20px",
                textAlign: "center",
                background: "linear-gradient(135deg, rgba(239, 68, 68, 0.18), rgba(18, 24, 38, 0.95))",
                border: "1px solid rgba(239, 68, 68, 0.45)",
                boxShadow: "0 10px 40px rgba(239, 68, 68, 0.25)",
              }}
            >
              <div style={{ fontSize: "2.5rem", marginBottom: "6px" }}>⚠️</div>
              <h3 style={{ fontSize: "1.2rem", fontWeight: "800", color: "#fca5a5", marginBottom: "12px" }}>
                Vyčistit dočasnou frontu?
              </h3>

              <div style={{ textAlign: "left", fontSize: "0.82rem", lineHeight: "1.5", color: "#cbd5e1", marginBottom: "20px", display: "flex", flexDirection: "column", gap: "8px" }}>
                <div style={{ background: "rgba(239, 68, 68, 0.12)", padding: "10px", borderRadius: "10px", border: "1px solid rgba(239, 68, 68, 0.25)" }}>
                  <strong style={{ color: "#fca5a5" }}>Co se stane:</strong> Smažou se pouze neprohlédnuté karty v paměti a ze serveru se stáhne čerstvá sada.
                </div>
                <div style={{ background: "rgba(16, 185, 129, 0.12)", padding: "10px", borderRadius: "10px", border: "1px solid rgba(16, 185, 129, 0.25)" }}>
                  <strong style={{ color: "#6ee7b7" }}>Co zůstane:</strong> Všechna naučená slovíčka, SRS fáze zapomínání, streak i kalendář jsou 100% v bezpečí!
                </div>
              </div>

              <div style={{ display: "flex", gap: "10px" }}>
                <button
                  type="button"
                  onClick={() => setShowResetModal(false)}
                  style={{
                    flex: 1,
                    padding: "11px",
                    borderRadius: "10px",
                    background: "rgba(255, 255, 255, 0.08)",
                    border: "1px solid rgba(255, 255, 255, 0.15)",
                    color: "#cbd5e1",
                    fontWeight: "700",
                    fontSize: "0.88rem",
                    cursor: "pointer",
                  }}
                >
                  Zrušit
                </button>
                <button
                  type="button"
                  onClick={handleConfirmResetQueue}
                  style={{
                    flex: 1,
                    padding: "11px",
                    borderRadius: "10px",
                    background: "linear-gradient(135deg, #ef4444, #dc2626)",
                    border: "none",
                    color: "#ffffff",
                    fontWeight: "800",
                    fontSize: "0.88rem",
                    boxShadow: "0 4px 15px rgba(239, 68, 68, 0.4)",
                    cursor: "pointer",
                  }}
                >
                  Vyčistit
                </button>
              </div>
            </div>
          </div>
        )}

        {showInstallModal && (
          <div
            onClick={() => setShowInstallModal(false)}
            style={{
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              background: "rgba(0, 0, 0, 0.75)",
              backdropFilter: "blur(8px)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "20px",
              zIndex: 100,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="glass-panel"
              style={{
                maxWidth: "360px",
                width: "100%",
                padding: "24px",
                textAlign: "center",
                border: "1px solid rgba(99, 102, 241, 0.4)",
              }}
            >
              <div style={{ fontSize: "2.4rem", marginBottom: "8px" }}>📲</div>
              <h3 style={{ fontSize: "1.15rem", fontWeight: "800", color: "#ffffff", marginBottom: "10px" }}>
                Jak spustit bez URL řádku
              </h3>
              <div style={{ textAlign: "left", fontSize: "0.84rem", color: "#cbd5e1", lineHeight: "1.6", display: "flex", flexDirection: "column", gap: "10px", marginBottom: "18px" }}>
                <div>
                  <strong>🍏 Na iPhone (Safari):</strong>
                  <br />
                  1. Dole klepni na tlačítko <strong>Sdílet</strong> (čtvereček se šipkou nahoru ⬆️).
                  <br />
                  2. Sjeď dolů a vyber <strong>„Přidat na plochu“</strong>.
                </div>
                <div>
                  <strong>🤖 Na Androidu (Chrome):</strong>
                  <br />
                  1. Nahoře klepni na <strong>tři tečky ⋮</strong>.
                  <br />
                  2. Zvol <strong>„Přidat na plochu“</strong> nebo <strong>„Instalovat aplikaci“</strong>.
                </div>
              </div>
              <button
                onClick={() => setShowInstallModal(false)}
                className="btn-primary"
                style={{ width: "100%", padding: "10px", fontSize: "0.9rem" }}
              >
                Rozumím 👍
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
