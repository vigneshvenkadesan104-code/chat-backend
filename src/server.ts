import { app } from "./app";
import { config } from "./config";

app.listen(config.PORT, () => console.log(`Chat backend listening on :${config.PORT}`));
