import type { Message } from "./types.js";

const en = {
  quality: "Graphics quality",
  maximum: "Maximum quality",
  balanced: "Balanced",
  saver: "Battery saver",
  maximumHelp: "Animated table and player lights. Full-speed flames.",
  balancedHelp: "Steady table light, pulsing players and 30 fps flames.",
  saverHelp: "Static lights and flames. No club fire. Glass and card actions stay available.",
  individual: "Individual effects",
  hint: "Saved on this device. Quality limits motion without changing these switches.",
  tableLight: "Table illumination",
  playerLight: "Player glow",
  flames: "Mafia flames",
  ignition: "Night reveal burn",
  clubFire: "Club card embers",
  entryBurn: "Club entry burn",
  localGlass: "Fallback card refraction and blur",
  reveals: "Role card flips",
  shimmer: "Glass highlights and sweeps",
  book: "Illustrated rules book",
  fireworks: "Developer fireworks",
  on: "On",
  off: "Off",
} as const satisfies Record<string, Message>;

const ru = {
  quality: "Качество графики",
  maximum: "Максимальное качество",
  balanced: "Баланс",
  saver: "Экономия заряда",
  maximumHelp: "Анимация подсветки стола и игроков. Максимальная плавность огня.",
  balancedHelp: "Статичная подсветка стола, пульсация игроков и огонь с частотой 30 кадров/с.",
  saverHelp:
    "Статичные свет и огонь. Без огня при входе в клуб. Стекло и анимации карт остаются доступны.",
  individual: "Отдельные эффекты",
  hint: "Сохраняются на этом устройстве. Качество ограничивает анимации, не меняя эти настройки.",
  tableLight: "Подсветка стола",
  playerLight: "Свечение игроков",
  flames: "Пламя мафии",
  ignition: "Огненное раскрытие ночью",
  clubFire: "Искры на карточках клубов",
  entryBurn: "Огонь при входе в клуб",
  localGlass: "Запасный эффект стекла на картах",
  reveals: "Перевороты карт ролей",
  shimmer: "Блики и переливы стекла",
  book: "Иллюстрированная книга правил",
  fireworks: "Фейерверк разработчика",
  on: "Вкл.",
  off: "Выкл.",
} as const satisfies Record<keyof typeof en, Message>;

export const graphicsMessages = { en, ru };
