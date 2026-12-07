import { CategoryRepository } from './domain/categoryRepository';
import { MerchantRuleRepository } from './domain/merchantRule';
import { CategoryCatalog } from './application/categoryCatalog';
import { CreateCategoryUseCase, DeleteCategoryUseCase, ListCategoriesUseCase, UpdateCategoryUseCase } from './application/categoryUseCases';
import { MerchantRuleBook } from './application/merchantRules';
import { RepositoryFactory } from '../../shared/infrastructure/database/repositoryFactory';

/**
 * User categories (FT-099): 8 + 8 starter categories per user, renamed, recoloured and hidden by the
 * user; their own ones added and, right after, taken back (FT-127). The catalog is also the category
 * resolver of the transaction module and the source of the category list in AI prompts.
 */
export class CategoryModule {
  private catalog: CategoryCatalog;
  private merchantRules?: MerchantRuleBook;

  /** Without a repository of rules the app's database is used, on first need. */
  constructor(private repository: CategoryRepository, private merchantRuleRepository?: MerchantRuleRepository) {
    this.catalog = new CategoryCatalog(repository);
  }

  static create(): CategoryModule {
    return new CategoryModule(RepositoryFactory.createCategoryRepository(), RepositoryFactory.createMerchantRuleRepository());
  }

  /** «Магазин → категория» (roadmap №4): the user's rules, read by card payments and statements. */
  getMerchantRules(): MerchantRuleBook {
    this.merchantRules ??= new MerchantRuleBook(
      this.merchantRuleRepository ?? RepositoryFactory.createMerchantRuleRepository(),
      this.catalog
    );
    return this.merchantRules;
  }

  getCatalog(): CategoryCatalog {
    return this.catalog;
  }

  getListCategoriesUseCase(): ListCategoriesUseCase {
    return new ListCategoriesUseCase(this.catalog);
  }

  getCreateCategoryUseCase(): CreateCategoryUseCase {
    return new CreateCategoryUseCase(this.catalog, this.repository);
  }

  getUpdateCategoryUseCase(): UpdateCategoryUseCase {
    return new UpdateCategoryUseCase(this.catalog, this.repository);
  }

  getDeleteCategoryUseCase(): DeleteCategoryUseCase {
    return new DeleteCategoryUseCase(this.catalog, this.repository);
  }
}
