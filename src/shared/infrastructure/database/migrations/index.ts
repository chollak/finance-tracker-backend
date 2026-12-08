import { Baseline1760600000000 } from './1760600000000-Baseline';
import { AmountMinor1760700000000 } from './1760700000000-AmountMinor';
import { UserSettings1760800000000 } from './1760800000000-UserSettings';
import { Categories1760900000000 } from './1760900000000-Categories';
import { Accounts1761000000000 } from './1761000000000-Accounts';
import { FxRates1761100000000 } from './1761100000000-FxRates';
import { RecordCurrencySource1761200000000 } from './1761200000000-RecordCurrencySource';
import { AccountMoves1761300000000 } from './1761300000000-AccountMoves';
import { TransactionDeletedAt1761400000000 } from './1761400000000-TransactionDeletedAt';
import { TransactionClientId1761500000000 } from './1761500000000-TransactionClientId';
import { TransactionSearchText1761600000000 } from './1761600000000-TransactionSearchText';
import { DisplayCurrency1761700000000 } from './1761700000000-DisplayCurrency';
import { BotMessages1761800000000 } from './1761800000000-BotMessages';
import { BotMessageQuestion1761900000000 } from './1761900000000-BotMessageQuestion';
import { NotificationsLog1762000000000 } from './1762000000000-NotificationsLog';
import { LoginTokens1762100000000 } from './1762100000000-LoginTokens';
import { AuditsGoals1762200000000 } from './1762200000000-AuditsGoals';
import { AuditFrozen1762300000000 } from './1762300000000-AuditFrozen';
import { NotificationDueOn1762400000000 } from './1762400000000-NotificationDueOn';
import { NotificationAttempts1762500000000 } from './1762500000000-NotificationAttempts';
import { AccountOpeningAt1762600000000 } from './1762600000000-AccountOpeningAt';
import { HandledMessages1762700000000 } from './1762700000000-HandledMessages';
import { AppSignatures1762800000000 } from './1762800000000-AppSignatures';
import { SyncSeq1762900000000 } from './1762900000000-SyncSeq';
import { StatementImports1763000000000 } from './1763000000000-StatementImports';
import { CaptureLeftovers1763100000000 } from './1763100000000-CaptureLeftovers';
import { MetricsDaily1763200000000 } from './1763200000000-MetricsDaily';
import { CategoryParent1763300000000 } from './1763300000000-CategoryParent';
import { MonthPlan1763400000000 } from './1763400000000-MonthPlan';
import { MerchantRules1763500000000 } from './1763500000000-MerchantRules';
import { SavingsGoals1763600000000 } from './1763600000000-SavingsGoals';
import { AccountMoveClientId1763700000000 } from './1763700000000-AccountMoveClientId';
import { ActivityDays1763800000000 } from './1763800000000-ActivityDays';

/**
 * Every schema change is a migration listed here, in order. Classes are listed explicitly instead of
 * a glob so the same list works from `src` (ts-jest, ts-node-dev) and from compiled `dist`.
 */
export const MIGRATIONS = [
  Baseline1760600000000,
  AmountMinor1760700000000,
  UserSettings1760800000000,
  Categories1760900000000,
  Accounts1761000000000,
  FxRates1761100000000,
  RecordCurrencySource1761200000000,
  AccountMoves1761300000000,
  TransactionDeletedAt1761400000000,
  TransactionClientId1761500000000,
  TransactionSearchText1761600000000,
  DisplayCurrency1761700000000,
  BotMessages1761800000000,
  BotMessageQuestion1761900000000,
  NotificationsLog1762000000000,
  LoginTokens1762100000000,
  AuditsGoals1762200000000,
  AuditFrozen1762300000000,
  NotificationDueOn1762400000000,
  NotificationAttempts1762500000000,
  AccountOpeningAt1762600000000,
  HandledMessages1762700000000,
  AppSignatures1762800000000,
  SyncSeq1762900000000,
  StatementImports1763000000000,
  CaptureLeftovers1763100000000,
  MetricsDaily1763200000000,
  CategoryParent1763300000000,
  MonthPlan1763400000000,
  MerchantRules1763500000000,
  SavingsGoals1763600000000,
  AccountMoveClientId1763700000000,
  ActivityDays1763800000000,
];
