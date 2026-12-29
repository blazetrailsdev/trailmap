/**
 * Register config/database.ts, as the framework's
 * `active_record.initialize_database` does at boot.
 *
 * Import it FIRST in a script that names a model in a static import. `Hub` and
 * `Stats` connect as they load (`connectsTo`, app/models/hub.ts), and a static
 * import is evaluated before the script can boot the application.
 */
import { Base } from "@blazetrails/activerecord";
import databaseConfigurations from "../../config/database.ts";

Base.configurations(databaseConfigurations);
