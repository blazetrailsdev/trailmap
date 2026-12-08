import { Migration } from "@blazetrails/activerecord";

/**
 * The package's `parity.config.ts` default export as JSON, from the package
 * summary's `parityConfig`. NULL on a commit synced before trails emitted it.
 */
export class AddParityConfigToPackageMeta extends Migration.get(8) {
  async change(): Promise<void> {
    await this.addColumn("package_meta", "parity_config", "text");
  }
}
