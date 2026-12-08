import { Transaction } from '../../../modules/transaction/domain/transactionEntity';
import { Result, ResultHelper } from '../../domain/types/Result';
import { ValidationError } from '../../domain/errors/AppError';
import { Validators, ValidationChain } from './validators';
import { normalizeSemanticType } from '../../../modules/transaction/domain/transactionSemanticType';
import { fromMinor } from '../../domain/money/money';
import { isClientId } from '../../../modules/transaction/domain/clientId';
import { todayDateOnly } from '../../domain/dates/dateOnly';
import { scalarText } from '../../domain/text/scalarText';

export class TransactionValidator {
  static validate(data: Record<string, unknown>): Result<Transaction, ValidationError[]> {
    const chain = new ValidationChain();

    // Amount: new writers send amountMinor (integer minor units), old ones amount in сум (FT-097)
    const amountMinor = Validators.moneyAmount(data);

    // Category: new writers send categoryId, old ones a category id/name (FT-099)
    const hasCategoryId = data.categoryId !== undefined && data.categoryId !== null && data.categoryId !== '';
    if (hasCategoryId) {
      chain.validate(Validators.string(data.categoryId, 'categoryId'));
    } else {
      chain
        .validate(Validators.required(data.category, 'category'))
        .validate(Validators.category(data.category));
    }

    // The note is optional (FT-113: manual entry saves without one); when sent it is text up to 500
    const hasDescription = data.description !== undefined && data.description !== null;
    if (hasDescription) {
      chain.validate(Validators.description(data.description));
    }

    // Validate required fields
    chain
      .validate(amountMinor)
      .validate(Validators.required(data.type, 'type'))
      .validate(Validators.transactionType(data.type))
      .validate(Validators.required(data.userId, 'userId'))
      .validate(Validators.string(data.userId, 'userId'));

    // Optional date validation (defaults to today if not provided)
    if (data.date !== undefined && data.date !== null && data.date !== '') {
      chain.validate(Validators.dateString(data.date, 'date'));
    }

    // Optional userName validation
    if (data.userName !== undefined && data.userName !== null) {
      chain.validate(Validators.string(data.userName, 'userName'));
    }

    // Optional merchant validation
    if (data.merchant !== undefined && data.merchant !== null) {
      chain.validate(Validators.string(data.merchant, 'merchant'));
    }

    // Optional account (FT-101); without it the record goes to the default account
    if (data.accountId !== undefined && data.accountId !== null) {
      chain.validate(Validators.string(data.accountId, 'accountId'));
    }

    // Optional currency (FT-103); must be the account's. Without it: the picked account's, else сум
    if (data.currency !== undefined && data.currency !== null) {
      chain.validate(Validators.oneOf(data.currency, ['UZS', 'USD'], 'currency'));
    }

    // Optional client id for the offline queue (FT-106): a repeat returns the same record
    if (data.clientId !== undefined && data.clientId !== null && !isClientId(data.clientId)) {
      chain.validate(ResultHelper.failure(new ValidationError('clientId must be up to 64 letters, digits or «-»', 'clientId')));
    }

    // Optional semanticType validation - only checked when explicitly provided
    if (data.semanticType !== undefined && data.semanticType !== null) {
      chain.validate(Validators.transactionSemanticType(data.semanticType));
    }

    // Optional needsReview validation - only checked when explicitly provided
    if (data.needsReview !== undefined && data.needsReview !== null) {
      chain.validate(Validators.boolean(data.needsReview, 'needsReview'));
    }

    const validationResult = chain.getResult();
    if (!validationResult.success) {
      return ResultHelper.failure(validationResult.error);
    }
    if (!amountMinor.success) {
      return ResultHelper.failure([amountMinor.error]); // already in the chain; narrows the type
    }

    // If all validations pass, create the transaction object
    // Default date to the user's today, not the UTC one (FT-175)
    const defaultDate = todayDateOnly();

    const transaction: Transaction = {
      amountMinor: amountMinor.data,
      amount: fromMinor(amountMinor.data),
      category: hasCategoryId ? '' : scalarText(data.category).trim(),
      categoryId: hasCategoryId ? scalarText(data.categoryId).trim() : undefined,
      accountId: data.accountId ? scalarText(data.accountId).trim() : undefined,
      currency: data.currency === 'USD' || data.currency === 'UZS' ? data.currency : undefined,
      // Records written through the API by hand; capture paths set their own source
      source: 'manual',
      description: hasDescription ? scalarText(data.description).trim() : '',
      type: data.type as 'income' | 'expense',
      semanticType: normalizeSemanticType(data.semanticType, data.type as 'income' | 'expense'),
      needsReview: data.needsReview === true,
      userId: scalarText(data.userId).trim(),
      userName: data.userName ? scalarText(data.userName).trim() : undefined,
      date: data.date ? scalarText(data.date).trim() : defaultDate,
      // Trimmed; empty or blank is none — stored NULL, as `PUT` clears one (#229, #210)
      merchant: typeof data.merchant === 'string' ? data.merchant.trim() || undefined : undefined,
      ...(isClientId(data.clientId) ? { clientId: data.clientId } : {}),
    };

    return ResultHelper.success(transaction);
  }

  static validatePartial(data: Record<string, unknown>): Result<Partial<Transaction>, ValidationError[]> {
    const chain = new ValidationChain();

    // Only validate fields that are present
    const hasAmount = data.amount !== undefined || data.amountMinor !== undefined;
    const amountMinor = hasAmount ? Validators.moneyAmount(data) : undefined;
    if (amountMinor) {
      chain.validate(amountMinor);
    }

    if (data.category !== undefined) {
      chain.validate(Validators.category(data.category));
    }

    if (data.description !== undefined) {
      chain.validate(Validators.description(data.description));
    }

    if (data.type !== undefined) {
      chain.validate(Validators.transactionType(data.type));
    }

    if (data.userId !== undefined) {
      chain.validate(Validators.string(data.userId, 'userId'));
    }

    if (data.date !== undefined) {
      chain.validate(Validators.dateString(data.date, 'date'));
    }

    if (data.userName !== undefined) {
      chain.validate(Validators.string(data.userName, 'userName'));
    }

    if (data.merchant !== undefined) {
      chain.validate(Validators.string(data.merchant, 'merchant'));
    }

    if (data.semanticType !== undefined) {
      chain.validate(Validators.transactionSemanticType(data.semanticType));
    }

    if (data.needsReview !== undefined) {
      chain.validate(Validators.boolean(data.needsReview, 'needsReview'));
    }

    const validationResult = chain.getResult();
    if (!validationResult.success) {
      return ResultHelper.failure(validationResult.error);
    }

    // Create partial transaction object with validated fields
    const partialTransaction: Partial<Transaction> = {};

    if (amountMinor?.success) {
      partialTransaction.amountMinor = amountMinor.data;
      partialTransaction.amount = fromMinor(amountMinor.data);
    }
    if (data.category !== undefined) partialTransaction.category = scalarText(data.category).trim();
    if (data.categoryId !== undefined) partialTransaction.categoryId = scalarText(data.categoryId).trim();
    if (data.description !== undefined) partialTransaction.description = scalarText(data.description).trim();
    // Checked above: the type, the semantic type and the flag are of their own values
    if (data.type !== undefined) partialTransaction.type = data.type as Transaction['type'];
    if (data.semanticType !== undefined) partialTransaction.semanticType = data.semanticType as Transaction['semanticType'];
    if (data.needsReview !== undefined) partialTransaction.needsReview = data.needsReview as boolean;
    if (data.userId !== undefined) partialTransaction.userId = scalarText(data.userId).trim();
    if (data.date !== undefined) partialTransaction.date = scalarText(data.date).trim();
    if (data.userName !== undefined) partialTransaction.userName = scalarText(data.userName).trim();
    if (data.merchant !== undefined) partialTransaction.merchant = scalarText(data.merchant).trim();

    return ResultHelper.success(partialTransaction);
  }
}