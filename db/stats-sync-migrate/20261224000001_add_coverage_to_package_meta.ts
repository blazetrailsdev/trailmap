import { Migration } from "@blazetrails/activerecord";

/**
 * Why each gate has a figure for the package or none, as JSON: the package
 * summary's `coverage`. NULL on a commit synced before trails emitted it, and
 * its pages then read as they did.
 */
export class AddCoverageToPackageMeta extends Migration.get(8) {
  async change(): Promise<void> {
    await this.addColumn("package_meta", "coverage", "text");
  }
}
