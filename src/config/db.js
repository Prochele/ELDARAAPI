const mysql = require('mysql2/promise');
require('./env');
const { databaseOptions } = require('./databaseOptions');

module.exports = mysql.createPool(databaseOptions());
