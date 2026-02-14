import express from "express"
import cors from "cors";
import config from "config"

app.config()
const app = express();
app.use(cors())

app.use(express.json())

const PORT = 8080;
app.listen(() =>{
 console.log(`Server is running on ${PORT}`)
})