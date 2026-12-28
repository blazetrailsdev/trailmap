import { Migration } from "@blazetrails/activerecord";

/** Which repository a charted package, and the PR its numbers came from, are of. Every existing row is trails'. */
export class AddRepositoryToParityDays extends Migration.get(8) {
  async change() {
    await this.addColumn("parity_days", "repository", "string", { null: false, default: "blazetrailsdev/trails" });
  }
}
